import type { PlatformOutbox } from './adapters';
import type { CaptureAIProvider, Connection } from './bridge';

export type CaptureAIPreferences = {
  provider: CaptureAIProvider;
  model: string;
  searchOnline: boolean;
};

const key = 'defaultPhotoAI';
export const captureAIDefaults: CaptureAIPreferences = {
  provider: 'chatgpt',
  model: '',
  searchOnline: false,
};

export async function readCaptureAIPreferences(
  outbox: PlatformOutbox,
  connection: Connection,
): Promise<CaptureAIPreferences> {
  const saved = await outbox.getValue(connection, key);
  // Older iPhone builds stored only the provider under this key.
  if (saved === 'apple' || saved === 'server') return { ...captureAIDefaults, provider: saved };
  if (!saved?.startsWith('{')) return captureAIDefaults;
  try {
    const { provider, model, searchOnline } = JSON.parse(saved) as Partial<CaptureAIPreferences>;
    return {
      provider:
        provider === 'apple' || provider === 'server' ? provider : captureAIDefaults.provider,
      model: typeof model === 'string' ? model : '',
      searchOnline: searchOnline === true,
    };
  } catch {
    return captureAIDefaults;
  }
}

export async function writeCaptureAIPreferences(
  outbox: PlatformOutbox,
  connection: Connection,
  preferences: CaptureAIPreferences,
) {
  const value = JSON.stringify(preferences);
  await outbox.setValue(connection, key, value);
  if ((await outbox.getValue(connection, key)) !== value) {
    throw new Error('The device did not retain the photo AI preferences');
  }
}
