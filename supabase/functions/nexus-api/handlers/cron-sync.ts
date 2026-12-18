import { createClient } from 'supabase'
import { corsHeaders } from '../../_shared/cors.ts'
import {
  DRAW_SCHEDULE_UTC_DAY,
  fetchLotobonheurMonthDraws,
  formatFrenchMonthParam,
  normalizeMonthParam,
  type ParsedOfficialDraw,
} from '../../_shared/lotobonheur-parser.ts'
import { handleForensicAutopsy } from './forensic-autopsy.ts'
import { handleSelfLearn } from './self-learn.ts'

const GRACE_DAYS = 2
const ACTIVE_WINDOW_DAYS = 21
const MAX_EXECUTION_TIME = 45000

const isoDay = (d: Date) => d.toISOString().slice(0, 10)
const numbersKey = (nums: number[] | null | undefined) =>
  Array.isArray(nums) && nums.length > 0 ? nums.join(',') : ''

export async function handleCronSync(req: Request, reqBody?: any): Promise<Response> {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders })
  }

  const startedAt = new Date()

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

    if (!supabaseUrl || !supabaseKey) {
      throw new Error('Configuration Supabase manquante.')
    }

    const supabase = createClient(supabaseUrl, supabaseKey, { auth: { persistSession: false } })

    // Sécurisation stricte de l'endpoint (pg_cron / service_role / utilisateur authentifié non-anonyme)
    const authHeader = req.headers.get('Authorization')
    const cronSecret = req.headers.get('x-cron-secret')
    let isAuthorized = false
    let triggerSource: 'cron' | 'manual' | 'internal' = 'internal'

    if (cronSecret) {
      try {
        const { data: verified } = await supabase.rpc('verify_cron_secret', { p_secret: cronSecret })
        if (verified === true) {
          isAuthorized = true
          triggerSource = 'cron'
        }
      } catch {
        isAuthorized = false
      }
    }
    if (!isAuthorized && authHeader) {
      const token = authHeader.replace(/^Bearer\s+/i, '').trim()
      if (token && token === supabaseKey) {
        isAuthorized = true
        triggerSource = 'internal'
      } else if (token) {
        const { data: { user }, error } = await supabase.auth.getUser(token)
        if (user && !error && !user.is_anonymous) {
          isAuthorized = true
          triggerSource = 'manual'
        }
      }
    }

    if (!isAuthorized) {
      return new Response(JSON.stringify({ error: 'Non autorisé.' }), {
        status: 401,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      })
    }

    const body = reqBody || await req.json().catch(() => ({}))
    const targetDrawName: string | undefined = body.drawName
    const manualTrigger = body.manualTrigger === true
    const requestedMonths: string[] | undefined = Array.isArray(body.months) ? body.months : undefined
    const monthsBackRaw = typeof body.monthsBack === 'number' ? Math.max(0, Math.min(6, Math.floor(body.monthsBack))) : null

    const now = new Date()
    const today = isoDay(now)
    const cutoff = isoDay(new Date(now.getTime() - GRACE_DAYS * 86400000))

    let months: string[]
    if (requestedMonths && requestedMonths.length > 0) {
      months = [...new Set(requestedMonths.slice(0, 6).map((m) => normalizeMonthParam(m, now)))]
    } else {
      const backCount = monthsBackRaw !== null ? monthsBackRaw : ((manualTrigger || now.getDate() <= 3) ? 1 : 0)
      months = []
      for (let i = 0; i <= backCount; i++) {
        months.push(formatFrenchMonthParam(new Date(now.getFullYear(), now.getMonth() - i, 1)))
      }
    }

    const log = {
      months: [] as string[],
      fetched_draws: 0,
      upserted: 0,
      unknown: new Set<string>(),
      missing: [] as Array<{ draw_name: string; date: string }>,
      cancelled_inferred: 0,
      caught_up: 0,
      snapshots_cancelled: 0,
      skipped_invalid: 0,
      http_errors: [] as Array<{ month: string; drawType?: string; status: number | string }>,
      errors: [] as string[],
    }

    const activeSince = isoDay(new Date(now.getTime() - ACTIVE_WINDOW_DAYS * 86400000))
    const { data: recent } = await supabase
      .from('draw_results')
      .select('draw_name')
      .gte('date', activeSince)
      .limit(2000)
    const activeNames = new Set<string>((recent || []).map((r: { draw_name: string }) => r.draw_name))
    const upsertedResults: Array<{ id: string; draw_name: string; date: string; gagnants: number[]; machine: number[] | null; version: number }> = []

    for (const monthParam of months) {
      log.months.push(monthParam)
      try {
        const parsed = await fetchLotobonheurMonthDraws({
          monthLabel: monthParam,
          targetDrawName,
          fallbackYear: now.getFullYear(),
          timeoutMs: 20000,
        })
        if (parsed.httpErrors.length > 0) {
          log.http_errors.push(...parsed.httpErrors)
        }
        parsed.unknown.forEach((u) => log.unknown.add(u))
        log.skipped_invalid += parsed.skippedInvalidCount

        const rows: ParsedOfficialDraw[] = parsed.rows
        log.fetched_draws += rows.length

        if (parsed.dayBlocks.size === 0) continue

        const sortedDays = [...parsed.dayBlocks].sort()
        const minDate = sortedDays[0]
        const maxDate = sortedDays[sortedDays.length - 1]

        const { data: existing } = await supabase
          .from('draw_results')
          .select('draw_name,date,gagnants,machine,version')
          .gte('date', minDate)
          .lte('date', maxDate)
          .limit(5000)
        const existingMap = new Map<string, { sig: string; version: number }>(
          (existing || []).map((r: any) => [
            `${r.draw_name}|${r.date}`,
            {
              sig: `${numbersKey(r.gagnants)}|${numbersKey(r.machine)}`,
              version: typeof r.version === 'number' && Number.isFinite(r.version) ? r.version : 1,
            },
          ])
        )

        const { data: cancels } = await supabase
          .from('draw_cancellations')
          .select('draw_name,date,source')
          .gte('date', minDate)
          .lte('date', maxDate)
        const cancelMap = new Map<string, string>((cancels || []).map((c: any) => [`${c.draw_name}|${c.date}`, c.source]))

        const changed = rows.filter((r) => {
          const prev = existingMap.get(`${r.draw_name}|${r.date}`)
          return prev?.sig !== `${numbersKey(r.gagnants)}|${numbersKey(r.machine)}`
        })

        const toProcess: Array<{ id: string; draw_name: string; date: string; isCorrection: boolean }> = []
        if (changed.length > 0) {
          const nowIso = new Date().toISOString()
          for (let i = 0; i < changed.length; i += 200) {
            const slice = changed.slice(i, i + 200)
            const payload = slice.map((r) => {
              const prev = existingMap.get(`${r.draw_name}|${r.date}`)
              return {
                ...r,
                version: prev ? prev.version + 1 : 1,
                updated_at: nowIso,
              }
            })
            const { data: upsertedData, error } = await supabase
              .from('draw_results')
              .upsert(payload, { onConflict: 'draw_name,date' })
              .select('id,draw_name,date,gagnants,machine,version')

            if (error) {
              log.errors.push(`upsert ${monthParam}: ${error.message}`)
            } else {
              log.upserted += slice.length
              if (upsertedData) {
                for (const row of upsertedData as Array<{ id: string; draw_name: string; date: string; gagnants: number[]; machine: number[] | null; version?: number }>) {
                  const version = typeof row.version === 'number' && Number.isFinite(row.version) ? row.version : 1
                  upsertedResults.push({
                    id: row.id,
                    draw_name: row.draw_name,
                    date: row.date,
                    gagnants: row.gagnants,
                    machine: row.machine,
                    version,
                  })
                  toProcess.push({
                    id: row.id,
                    draw_name: row.draw_name,
                    date: row.date,
                    isCorrection: version > 1,
                  })
                }
              }
            }
          }
        }

        // Retirer toute annulation 'auto' si le tirage officiel est finalement paru ou déjà présent en base
        const publishedKeys = new Set<string>([...parsed.foundKeys, ...existingMap.keys()])
        for (const key of publishedKeys) {
          if (cancelMap.get(key) === 'auto') {
            const [name, date] = key.split('|')
            await supabase.from('draw_cancellations').delete().eq('draw_name', name).eq('date', date).eq('source', 'auto')
            cancelMap.delete(key)
          }
        }

        // Détection d'annulations / jours fériés manquants après GRACE_DAYS
        const autoCancel: Array<Record<string, unknown>> = []
        for (const day of sortedDays) {
          if (day >= today) continue
          const expected = DRAW_SCHEDULE_UTC_DAY[new Date(`${day}T00:00:00Z`).getUTCDay()] || []
          for (const name of expected) {
            if (targetDrawName && targetDrawName !== 'ALL' && name.toUpperCase() !== targetDrawName.toUpperCase()) continue
            if (parsed.failedDrawTypes.has(name)) continue
            const key = `${name}|${day}`
            if (!activeNames.has(name) || parsed.foundKeys.has(key) || existingMap.has(key) || cancelMap.has(key)) continue
            if (day <= cutoff) {
              autoCancel.push({
                draw_name: name,
                date: day,
                source: 'auto',
                reason: `Absent du site officiel plus de ${GRACE_DAYS} jours après la date`,
              })
            } else {
              log.missing.push({ draw_name: name, date: day })
            }
          }
        }
        if (autoCancel.length > 0) {
          const { error } = await supabase
            .from('draw_cancellations')
            .upsert(autoCancel, { onConflict: 'draw_name,date', ignoreDuplicates: true })
          if (error) log.errors.push(`cancellations: ${error.message}`)
          else log.cancelled_inferred += autoCancel.length
        }

        // Autopsie & self-learn pour les nouveaux tirages (PENDING) ou corrections (PENDING + AUDITED)
        for (const result of toProcess) {
          if (Date.now() - startedAt.getTime() > MAX_EXECUTION_TIME) {
            log.errors.push('timeout avant la fin des autopsies')
            break
          }
          const allowedStatuses = result.isCorrection ? ['PENDING', 'AUDITED'] : ['PENDING']
          const { data: snapshots } = await supabase
            .from('prediction_snapshots')
            .select('id,status')
            .eq('draw_name', result.draw_name)
            .in('status', allowedStatuses)
            .or(`target_date.is.null,target_date.lte.${result.date}`)

          if (snapshots && snapshots.length > 0) {
            for (let i = 0; i < snapshots.length; i += 5) {
              const chunk = snapshots.slice(i, i + 5)
              await Promise.all(
                chunk.map((snap: { id: string; status: string }) =>
                  handleForensicAutopsy(
                    req,
                    { snapshotId: snap.id, drawResultId: result.id },
                    { systemTrusted: true }
                  ).catch((e) =>
                    console.error(`Forensic autopsy trigger error for ${snap.id}:`, e)
                  )
                )
              )
            }
            const hasPending = snapshots.some((s: { status: string }) => s.status === 'PENDING')
            if (hasPending && Date.now() - startedAt.getTime() <= MAX_EXECUTION_TIME) {
              await handleSelfLearn(
                req,
                { drawName: result.draw_name },
                { internalSystem: true }
              ).catch((e) => console.error('Self-learn trigger error:', e))
            }
          }
        }
      } catch (e: any) {
        log.errors.push(`${monthParam}: ${e?.message || String(e)}`)
      }
    }

    // Rattrapage : snapshots PENDING dont le résultat existe déjà (écrit par un autre chemin)
    // ou dont le tirage a été annulé.
    try {
      const { data: pendings } = await supabase
        .from('prediction_snapshots')
        .select('id, draw_name, target_date, created_at')
        .eq('status', 'PENDING')
        .or(`target_date.is.null,target_date.lte.${today}`)
        .limit(40)

      const drawsToLearn = new Set<string>()
      for (const snap of (pendings || []) as Array<{ id: string; draw_name: string; target_date: string | null; created_at?: string }>) {
        if (Date.now() - startedAt.getTime() > MAX_EXECUTION_TIME) {
          log.errors.push('timeout avant la fin du rattrapage')
          break
        }

        let resId: string | null = null
        if (snap.target_date) {
          const { data: res } = await supabase
            .from('draw_results')
            .select('id')
            .eq('draw_name', snap.draw_name)
            .eq('date', snap.target_date)
            .maybeSingle()
          resId = res?.id ?? null
        } else {
          const minDate = typeof snap.created_at === 'string' && snap.created_at.length >= 10 ? snap.created_at.slice(0, 10) : today
          const { data: res } = await supabase
            .from('draw_results')
            .select('id')
            .eq('draw_name', snap.draw_name)
            .gte('date', minDate)
            .order('date', { ascending: true })
            .limit(1)
            .maybeSingle()
          resId = res?.id ?? null
        }

        if (resId) {
          const autopsyResp = await handleForensicAutopsy(
            req,
            { snapshotId: snap.id, drawResultId: resId },
            { systemTrusted: true }
          ).catch((e) => {
            console.error(`rattrapage autopsy ${snap.id}:`, e)
            return null
          })
          if (autopsyResp && autopsyResp.ok) {
            drawsToLearn.add(snap.draw_name)
            log.caught_up++
          }
          continue
        }

        if (snap.target_date) {
          const { data: canc } = await supabase
            .from('draw_cancellations')
            .select('draw_name')
            .eq('draw_name', snap.draw_name)
            .eq('date', snap.target_date)
            .maybeSingle()
          if (canc) {
            const { error: cancelUpdateErr } = await supabase
              .from('prediction_snapshots')
              .update({ status: 'CANCELLED', updated_at: new Date().toISOString() })
              .eq('id', snap.id)
              .eq('status', 'PENDING')
            if (!cancelUpdateErr) log.snapshots_cancelled++
          }
        }
      }

      for (const name of drawsToLearn) {
        if (Date.now() - startedAt.getTime() > MAX_EXECUTION_TIME) break
        await handleSelfLearn(
          req,
          { drawName: name },
          { internalSystem: true }
        ).catch((e) => console.error('self-learn rattrapage:', e))
      }
    } catch (e: any) {
      log.errors.push(`rattrapage: ${e?.message || String(e)}`)
    }

    // Journalisation sécurisée (ignore silencieusement si la table sync_logs n'est pas encore créée)
    const noData = log.fetched_draws === 0 && log.upserted === 0 && log.caught_up === 0 && log.snapshots_cancelled === 0
    const status =
      log.errors.length === 0 && log.http_errors.length === 0
        ? 'success'
        : noData && (log.errors.length > 0 || log.http_errors.length >= Math.max(1, log.months.length))
          ? 'error'
          : 'partial'

    try {
      await supabase.from('sync_logs').insert({
        started_at: startedAt.toISOString(),
        finished_at: new Date().toISOString(),
        trigger_source: triggerSource,
        status,
        months: log.months,
        fetched_draws: log.fetched_draws,
        upserted: log.upserted,
        unknown_draw_names: [...log.unknown],
        missing: log.missing,
        cancelled_inferred: log.cancelled_inferred,
        autopsies_caught_up: log.caught_up,
        snapshots_cancelled: log.snapshots_cancelled,
        http_errors: log.http_errors,
        error: log.errors.length ? log.errors.join(' | ').slice(0, 2000) : null,
        duration_ms: Date.now() - startedAt.getTime(),
      })
    } catch {
      // Non bloquant si migration sync_logs non encore appliquée
    }

    return new Response(
      JSON.stringify({
        success: status !== 'error',
        status,
        count: log.upserted,
        fetched: log.fetched_draws,
        upserted: log.upserted,
        cancelled_inferred: log.cancelled_inferred,
        caught_up: log.caught_up,
        snapshots_cancelled: log.snapshots_cancelled,
        skipped_invalid: log.skipped_invalid,
        months: log.months,
        http_errors: log.http_errors,
        errors: log.errors,
        results: upsertedResults,
        message: `Sync OK : ${log.upserted} mis à jour sur ${log.fetched_draws} tirages lus.`,
      }),
      {
        status: status === 'error' ? 502 : 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      }
    )
  } catch (error: any) {
    return new Response(JSON.stringify({ success: false, error: error?.message || 'Unknown error' }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    })
  }
}
