import { AppError } from '../common/errors';
import { AssistantUpstreamError } from './llm/types';

/** Carries an upstream failure's safe message into the API's error envelope. */
export async function upstream<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (!(error instanceof AssistantUpstreamError)) throw error;
    throw new AppError(
      error.reason === 'rate' ? 'RATE_LIMITED' : error.reason === 'unavailable' ? 'PROVIDER_UNAVAILABLE' : 'CONFLICT',
      error.message,
    );
  }
}
