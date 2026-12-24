// npm run user — manage the accounts that can sign in to the jobs board.
//
//   npm run user -- add <name>              create an account; asks you to type a password
//                                           (hidden, twice), or press Enter to get a generated one
//   npm run user -- add <name> <password>   ...or give the password right away (8+ characters)
//   npm run user -- passwd <name> [<password>]   new password (signs that user out everywhere)
//   npm run user -- signout <name>          end the account's session, so it can sign in again
//                                           (one session per account: a lost cookie would block it)
//   npm run user -- remove <name>           delete an account
//   npm run user -- list                    show all accounts
//
// `--password <pw>` also works in cmd and bash, but Windows PowerShell's npm drops that flag,
// so the plain form after the name is the one that works everywhere.
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline";
import { countUsers, createUser, deleteUser, endSessions, listUsers, MIN_PASSWORD, setPassword, USERNAME_RE, userExists } from "./auth.js";

const args = process.argv.slice(2);
let flagPassword: string | undefined;
const positional: string[] = [];
for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  if (a === "--password") flagPassword = args[++i];
  else if (a.startsWith("--password=")) flagPassword = a.slice("--password=".length);
  else positional.push(a);
}
const [cmd, name, positionalPassword] = positional;
const given = flagPassword ?? positionalPassword;

/** 16 characters, letters and digits, easy to type. */
function generatePassword(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  return [...randomBytes(16)].map((b) => chars[b % chars.length]).join("");
}

/** Reads one line from the terminal without showing it (a * per character). */
function askHidden(question: string): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.resume();
    let value = "";
    const finish = () => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write("\n");
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          finish();
          resolve(value);
          return;
        }
        if (ch === "\u0003") {
          // Ctrl+C
          finish();
          process.exit(130);
        }
        if (ch === "\u007f" || ch === "\b") {
          if (value) {
            value = value.slice(0, -1);
            process.stdout.write("\b \b");
          }
          continue;
        }
        if (ch === "\u001b") break; // arrow keys and other escape sequences: ignore the rest
        if (ch < " ") continue;
        value += ch;
        process.stdout.write("*");
      }
    };
    stdin.on("data", onData);
  });
}

/** Reads one visible line (when input is piped, or the terminal can't hide typing). */
function askLine(question: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let answered = false;
    rl.question(question, (answer) => {
      answered = true;
      rl.close();
      resolve(answer);
    });
    rl.on("close", () => {
      if (!answered) resolve("");
    });
  });
}

/** Asks for a new password. Returns "" when the user wants a generated one. */
async function askPassword(username: string): Promise<string> {
  const prompt = `Password for "${username}" (at least ${MIN_PASSWORD} characters, or just press Enter to generate one): `;
  if (!process.stdin.isTTY) return (await askLine(prompt)).trim();
  for (;;) {
    const first = await askHidden(prompt);
    if (!first) return "";
    if (first.length < MIN_PASSWORD) {
      console.log(`Too short: at least ${MIN_PASSWORD} characters. Try again.`);
      continue;
    }
    const again = await askHidden("Type it again: ");
    if (again === first) return first;
    console.log("The two passwords don't match. Try again.");
  }
}

/** The password to use: given on the command line, typed in, or generated. */
async function choosePassword(username: string): Promise<{ password: string; generated: boolean }> {
  const typed = given ?? (await askPassword(username));
  return typed ? { password: typed, generated: false } : { password: generatePassword(), generated: true };
}

function usage(): never {
  console.log(
    [
      "Usage:",
      "  npm run user -- add <name> [<password>]      (no password: you are asked to type one)",
      "  npm run user -- passwd <name> [<password>]",
      "  npm run user -- signout <name>               (end its session, so it can sign in again)",
      "  npm run user -- remove <name>",
      "  npm run user -- list",
    ].join("\n"),
  );
  process.exit(1);
}

async function main(): Promise<void> {
  switch (cmd) {
    case "add": {
      if (!name) usage();
      // Check the name first, so nobody types a password only to hear the name is taken.
      if (!USERNAME_RE.test(name)) throw new Error("Username must be 3–32 characters: letters, digits, dot, dash or underscore.");
      if (userExists(name)) throw new Error(`User "${name}" already exists. To change its password: npm run user -- passwd ${name}`);
      const { password, generated } = await choosePassword(name);
      createUser(name, password);
      console.log(`Created user "${name}".`);
      if (generated) console.log(`Password: ${password}\n(Shown once. Change it any time with: npm run user -- passwd ${name})`);
      break;
    }
    case "passwd": {
      if (!name) usage();
      if (!userExists(name)) throw new Error(`No user "${name}".`);
      const { password, generated } = await choosePassword(name);
      setPassword(name, password);
      console.log(`Password changed for "${name}". They are signed out on all devices.`);
      if (generated) console.log(`New password: ${password}`);
      break;
    }
    case "signout": {
      if (!name) usage();
      const n = endSessions(name);
      if (n === null) throw new Error(`No user "${name}".`);
      console.log(n ? `Signed "${name}" out. They can sign in again on any device.` : `"${name}" wasn't signed in anywhere.`);
      break;
    }
    case "remove": {
      if (!name) usage();
      if (!deleteUser(name)) throw new Error(`No user "${name}".`);
      console.log(`Removed user "${name}".${countUsers() === 0 ? " There are no accounts left, so nobody can sign in." : ""}`);
      break;
    }
    case "list": {
      const users = listUsers();
      if (!users.length) console.log("No accounts yet. Create one with: npm run user -- add <name>");
      for (const u of users) {
        const now = u.signed_in_since ? `signed in since ${u.signed_in_since}` : "not signed in";
        console.log(`${u.username.padEnd(24)} ${now.padEnd(36)} created ${u.created_at}  last sign-in ${u.last_login_at ?? "never"}`);
      }
      break;
    }
    default:
      usage();
  }
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
