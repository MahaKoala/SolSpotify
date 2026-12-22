const SECRET_PATTERNS = [
  /(refresh_token|access_token|client_secret|SPOTIFY_REFRESH_TOKEN|SPOTIFY_CLIENT_SECRET|DISCORD_TOKEN)\s*[=:]\s*([^\s,;]+)/gi,
  /(Authorization:\s*(?:Bearer|Basic)\s+)(\S+)/gi,
  /("(?:refresh_token|access_token|client_secret|token)"\s*:\s*")([^"]+)(")/gi
];

export function redactSecrets(value) {
  if (value == null) return value;
  let text = String(value);
  for (const pattern of SECRET_PATTERNS) {
    text = text.replace(pattern, (...args) => {
      if (pattern.source.startsWith('("')) {
        return `${args[1]}[redacted]${args[3]}`;
      }
      if (pattern.source.startsWith('(Authorization')) {
        return `${args[1]}[redacted]`;
      }
      return `${args[1]}=[redacted]`;
    });
  }
  return text;
}

export function logInfo(message, ...rest) {
  console.log(redactSecrets(message), ...rest.map((item) => (typeof item === 'string' ? redactSecrets(item) : item)));
}

export function logWarn(message, ...rest) {
  console.warn(redactSecrets(message), ...rest.map((item) => (typeof item === 'string' ? redactSecrets(item) : item)));
}

export function logError(message, ...rest) {
  console.error(redactSecrets(message), ...rest.map((item) => (typeof item === 'string' ? redactSecrets(item) : item)));
}
