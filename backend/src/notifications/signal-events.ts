import { EventEmitter } from 'events';

/**
 * Shared EventEmitter for SND / public lifecycle events.
 * Extracted into a zero-dependency module so TelegramBotService and tests
 * never have to pull in heavy broker/market-data providers at import time.
 */
export const publishEvents = new EventEmitter();
publishEvents.setMaxListeners(100);

/**
 * Isolated EventEmitter for EFractal (Elite Fractal) lifecycle events.
 * Strictly separated from public `publishEvents` so EFractal NEVER leaks
 * to trader/admin dashboards, public SSE, or BrokerFeedDispatcher.
 */
export const eliteFractalEvents = new EventEmitter();
eliteFractalEvents.setMaxListeners(50);
