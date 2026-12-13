#!/usr/bin/env node
// Prints the values for the OAuth static client + consent
// password. Raw secrets go to stdout ONLY — this script never writes to disk.
// Node 24 built-ins only (node:crypto), no dependencies.

import { createHash, randomBytes } from 'node:crypto';

const MIN_CONSENT_PASSWORD_LENGTH = 16;
const CTRL_D = '';
const CTRL_C = '';
const BACKSPACE = '';

function sha256Hex(input) {
  return createHash('sha256').update(input).digest('hex');
}

/** Reads a line from stdin without echoing it to the terminal (consent password). */
function readHiddenLine(promptText) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stdout.write(promptText);

    if (!stdin.isTTY) {
      // Piped input (e.g. CI) — no terminal to hide echo from anyway.
      let buf = '';
      stdin.setEncoding('utf8');
      stdin.on('data', (chunk) => { buf += chunk; });
      stdin.on('end', () => resolve(buf.replace(/\r?\n$/, '')));
      stdin.on('error', reject);
      return;
    }

    let input = '';
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    const onData = (char) => {
      if (char === '\n' || char === '\r' || char === CTRL_D) {
        stdin.removeListener('data', onData);
        stdin.setRawMode(false);
        stdin.pause();
        process.stdout.write('\n');
        resolve(input);
        return;
      }
      if (char === CTRL_C) {
        stdin.setRawMode(false);
        process.stdout.write('\n');
        process.exit(1);
      }
      if (char === BACKSPACE || char === '\b') {
        input = input.slice(0, -1);
        return;
      }
      input += char;
    };
    stdin.on('data', onData);
  });
}

async function main() {
  const clientId = randomBytes(16).toString('hex');
  const clientSecret = randomBytes(32).toString('base64url');
  const clientSecretHash = sha256Hex(clientSecret);
  const signingSecret = randomBytes(32).toString('base64');

  const consentPassword = await readHiddenLine('Consent password (input hidden, will be hashed — never stored raw): ');
  if (consentPassword.length < MIN_CONSENT_PASSWORD_LENGTH) {
    console.error(`Consent password must be at least ${MIN_CONSENT_PASSWORD_LENGTH} characters.`);
    process.exitCode = 1;
    return;
  }
  const consentPasswordHash = sha256Hex(consentPassword);

  console.log('');
  console.log('# --- put each value in its own secret file (chmod 600); this script never writes to disk ---');
  console.log(`MCP_OAUTH_CLIENT_ID=${clientId}   # plain env, not a secret`);
  console.log(`MCP_OAUTH_CLIENT_SECRET_HASH_FILE content: ${clientSecretHash}`);
  console.log(`MCP_OAUTH_SIGNING_SECRET_FILE content: ${signingSecret}`);
  console.log(`MCP_CONSENT_PASSWORD_HASH_FILE content: ${consentPasswordHash}`);
  console.log('');
  console.log('# Give this raw secret to the connector ONCE (client_credentials grant).');
  console.log('# It is not recoverable from the hash above — if lost, regenerate and re-add the connector.');
  console.log(`# MCP_OAUTH_CLIENT_SECRET (raw, do not store in a file): ${clientSecret}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
