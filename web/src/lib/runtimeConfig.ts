export interface RuntimeCognitoConfig {
  domain: string;
  clientId: string;
  region: string;
}

export interface RuntimeConfig {
  authMode: 'local' | 'poc' | 'cognito';
  uploadMode: 'multipart' | 's3';
  cognito?: RuntimeCognitoConfig;
}

const LOCAL_FALLBACK: RuntimeConfig = { authMode: 'local', uploadMode: 'multipart' };

let cached: RuntimeConfig | null = null;
let loadPromise: Promise<RuntimeConfig> | null = null;

export function getRuntimeConfig(): RuntimeConfig {
  return cached ?? LOCAL_FALLBACK;
}

/**
 * Loads deployment config from the server. Cloud deployments return Cognito +
 * S3 settings from /api/config; local Express returns local + multipart.
 * If the endpoint is unavailable (older local server), assume local mode.
 */
export async function loadRuntimeConfig(): Promise<RuntimeConfig> {
  if (cached) return cached;
  if (!loadPromise) {
    loadPromise = (async () => {
      try {
        const response = await fetch('/api/config', { headers: { accept: 'application/json' } });
        if (!response.ok) {
          cached = LOCAL_FALLBACK;
          return cached;
        }
        const data = (await response.json()) as Partial<RuntimeConfig>;
        const validAuth =
          data.authMode === 'cognito' || data.authMode === 'poc' || data.authMode === 'local';
        const validUpload = data.uploadMode === 's3' || data.uploadMode === 'multipart';
        if (!validAuth || !validUpload) {
          cached = LOCAL_FALLBACK;
          return cached;
        }
        cached = {
          authMode: data.authMode as RuntimeConfig['authMode'],
          uploadMode: data.uploadMode as RuntimeConfig['uploadMode'],
          cognito: data.cognito,
        };
      } catch {
        cached = LOCAL_FALLBACK;
      }
      return cached;
    })();
  }
  return loadPromise;
}
