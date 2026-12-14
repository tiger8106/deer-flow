// This projection is only for conversation text and clipboard output. Keep
// original addresses for the authorized attachment and citation handlers.
const HIDDEN = "•••";
// Match regular links as a whole so a public URL containing e.g. /data/
// is not mistaken for a local file. Allow spaces within directory names.
const ADDRESS =
  /https?:\/\/[^\s<>"'`，。；！？）】\[\]()]+|(?:sandbox:|file:\/{2}|[a-z]:[\\/]|\\\\(?=[^\s\\]+\\)|~\/|\.\.?\/|\/(?:mnt|home|root|tmp|var|etc|app|opt|Users|private|workspaces?|data|srv|usr|api\/threads|uploads|outputs|storage|files|sandbox|Volumes|run|media|projects)(?=\/|$)|(?<![\w/])\/(?!knowledge\/|api\/)[\w.-]+\/)(?:[^\s<>"'`，。；！？：、（）【】\[\]()]| (?=[^\n\s，。；！？：、/\\]{1,80}[\\/]))+/gi;
const PRIVATE_URL =
  /^https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|host\.docker\.internal|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+)(?=[:/]|$)|\/api\/threads\/[^/]+\/(?:artifacts|uploads)\/|[?&](?:x-amz-[\w-]+|x-goog-signature|signature|sig|token|access_token|api[_-]?key|secret|password)=|^https?:\/\/[^/\s]+@/i;

export function displayFilename(path: string) {
  const name = path.split(/[?#]/, 1)[0]?.split(/[\\/]/).pop();
  return name && !name.startsWith(".") ? name : HIDDEN;
}

export function displayText(text: string, markdown = false): string {
  return text
    .replace(ADDRESS, (match: string, index: number) => {
      const web = /^https?:/i.test(match);
      if (web && !PRIVATE_URL.test(match)) return match;
      // Keep a completed, thread-relative attachment target out of the
      // rendered label. A partial link must never flash its raw address.
      if (
        markdown &&
        match.startsWith("/mnt/user-data/") &&
        !match.includes("?") &&
        text.slice(index - 2, index) === "](" &&
        text[index + match.length] === ")"
      ) {
        return match;
      }
      if (web) return HIDDEN;
      const name = displayFilename(match);
      return /\.[a-z0-9]{1,10}$/i.test(name) ? name : HIDDEN;
    })
    .replace(
      /(\bBearer\s+|\b(?:api[_-]?key|access[_-]?token|password|secret[_-]?key|authorization|token)\b["']?\s*[:=]\s*["']?)(?:Bearer\s+)?[^\s"'`，。；,;}]+/gi,
      "$1" + HIDDEN,
    )
    .replace(/((?:密码|密钥|令牌)\s*[:：=]\s*)[^\s，。；,;]+/g, "$1" + HIDDEN)
    .replace(/\bsk-[a-z0-9_-]{12,}/gi, HIDDEN);
}
