// The environment the programs of the AIs get. Keys, tokens and passwords of
// other programs stay out: a command an AI runs could otherwise read them, also
// when a web page it read talked it into it.

/** Names of variables that hold keys, tokens or passwords. */
const SECRET_NAME = /TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|CREDENTIAL|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|_KEY$/i

/** The environment without its secrets, except the ones a program needs for itself. */
export function withoutSecrets(base: NodeJS.ProcessEnv, keep: readonly string[] = []): Record<string, string | undefined> {
  const kept = new Set(keep.map((name) => name.toUpperCase()))
  const env: Record<string, string | undefined> = {}
  for (const [name, value] of Object.entries(base)) {
    if (SECRET_NAME.test(name) && !kept.has(name.toUpperCase())) continue
    env[name] = value
  }
  return env
}
