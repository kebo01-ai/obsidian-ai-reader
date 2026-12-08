import { readFile } from "node:fs/promises";

export async function relayInstaller() {
  const files = ["compose.yaml", "Caddyfile", "Dockerfile", ".dockerignore", "package.json",
    "package-lock.json", "http.cjs", "server.cjs", "install.sh"];
  const payload = await Promise.all(files.map(async name => {
    const source = await readFile(new URL("../relay/" + name, import.meta.url), "utf8");
    if (/^(?:AI_READER_FILE|AI_READER_SETUP)$/m.test(source)) throw Error(`Relay file ${name} contains heredoc delimiter`);
    return `cat > '${name}' <<'AI_READER_FILE'\n${source.trimEnd()}\nAI_READER_FILE`;
  }));
  return [
    "sh <<'AI_READER_SETUP'", "set -eu", "umask 077",
    "docker compose version >/dev/null", "command -v openssl >/dev/null",
    'base=${XDG_DATA_HOME:-"$HOME/.local/share"}',
    'dir="$base/ai-reader-relay"', 'mkdir -p "$base"',
    'if mkdir "$dir" 2>/dev/null; then',
    '  touch "$dir/.ai-reader-install"',
    'elif [ ! -f "$dir/.ai-reader-install" ]; then',
    '  echo "Directory already in use: $dir" >&2; exit 1',
    'fi', 'cd "$dir"',
    'domain=${RELAY_DOMAIN:-}',
    'if [ ! -f .env ] && [ -z "$domain" ]; then',
    "  printf 'Relay domain: ' >/dev/tty; IFS= read -r domain </dev/tty",
    'fi', ...payload,
    'sh install.sh "$domain"',
    'printf "Device key file: %s/.env\\n" "$dir"',
    'AI_READER_SETUP',
  ].join("\n");
}
