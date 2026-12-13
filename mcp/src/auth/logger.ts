const MAX_LOGGED_LENGTH = 200;

/** Caps a value chosen by a third party (resource, scope, origin, error text) before it reaches a log line. */
export const clip = (value: string, max: number = MAX_LOGGED_LENGTH): string => (value.length > max ? `${value.slice(0, max)}…` : value);

/** The capped origin of a URI for a log line; 'invalid' when it does not parse. */
export const safeOrigin = (uri: string): string => {
  try {
    return clip(new URL(uri).origin);
  } catch {
    return 'invalid';
  }
};

export const logger = {
  info: (msg: string, meta?: Record<string, unknown>): void => {
    console.log(JSON.stringify({ level: 'info', message: msg, ...meta }));
  },
  warn: (msg: string, meta?: Record<string, unknown>): void => {
    console.warn(JSON.stringify({ level: 'warn', message: msg, ...meta }));
  },
  error: (msg: string, meta?: Record<string, unknown>): void => {
    console.error(JSON.stringify({ level: 'error', message: msg, ...meta }));
  },
};
