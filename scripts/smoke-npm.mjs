// Starts an installed fronybrowser bin over stdio, as a desktop client would, and checks what it serves:
// initialize, the local tool list and help. Needs no Chrome. Run by publish.yml on the packed tarball (ABR-049).
//   node scripts/smoke-npm.mjs <path to backend/api/dist/npm/fronybrowser.js>
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const bin = process.argv[2];
if (!bin) throw new Error('usage: node scripts/smoke-npm.mjs <bin>');
const dataDir = mkdtempSync(join(tmpdir(), 'fronybrowser-smoke-'));
const client = new Client({ name: 'smoke', version: '0' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin], env: { ...process.env, FRONYBROWSER_DATA_DIR: dataDir }, stderr: 'inherit' }));

const fail = (msg) => { console.error(`smoke: ${msg}`); process.exit(1); };
const { name, version } = client.getServerVersion() ?? {};
const tools = (await client.listTools()).tools.map((t) => t.name);
const help = (await client.callTool({ name: 'help', arguments: {} })).content?.[0]?.text ?? '';
await client.close();

if (name !== 'FronyBrowser') fail(`server name ${name}`);
for (const t of ['help', 'session_begin', 'open_url', 'page_tree', 'click_element', 'fill_field']) if (!tools.includes(t)) fail(`missing tool ${t}`);
if (tools.includes('vault_list')) fail('vault_list is served in local mode');
if (!help.startsWith('# FronyBrowser') || help.includes('<!-- shared')) fail('help guide is not the composed local guide');
console.log(`smoke: FronyBrowser ${version}, ${tools.length} tools, guide ${help.length} chars`);
