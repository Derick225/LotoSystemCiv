// Déclarations ambiantes pour permettre à tsc --noEmit et Vitest de typer
// les Edge Functions Deno importées dans tests/ sans altérer le runtime Deno.

declare namespace Deno {
  namespace env {
    function get(key: string): string | undefined;
  }
  function serve(
    handler: (req: Request) => Response | Promise<Response>
  ): void;
}

declare module 'supabase' {
  export * from '@supabase/supabase-js';
}

declare module 'genai' {
  export enum Type {
    TYPE_UNSPECIFIED = 'TYPE_UNSPECIFIED',
    STRING = 'STRING',
    NUMBER = 'NUMBER',
    INTEGER = 'INTEGER',
    BOOLEAN = 'BOOLEAN',
    ARRAY = 'ARRAY',
    OBJECT = 'OBJECT',
  }

  export interface GenerateContentResponse {
    text?: string;
  }

  export class GoogleGenAI {
    constructor(options: { apiKey: string });
    models: {
      generateContent(params: {
        model: string;
        contents: unknown;
        config?: Record<string, unknown>;
      }): Promise<GenerateContentResponse>;
    };
  }
}
