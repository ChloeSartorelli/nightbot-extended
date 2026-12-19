import { capacityLevel } from './limits.js';

// Logs a failure with the error name and message. The error object and its stack can hold a request URL,
// a token, or other private data, so they are never logged. `context` adds plain fields, for example the provider.
export function logFailure(message, error, context = {}) {
    console.error(message, { ...context, name: error?.name, message: error?.message });
}

// Logs a warning when `count` nears or reaches a limit of a run (see capacityLevel() in src/limits.js).
// `name` is the subject in the warning text, for example 'channel' gives 'channel-limit-near'.
export function logCapacityWarning(task, name, count, { warningAt, limit }) {
    const level = capacityLevel(count, { warningAt, limit });
    if (level !== null) {
        console.warn(JSON.stringify({ task, warning: `${name}-limit-${level}`, count, limit }));
    }
}
