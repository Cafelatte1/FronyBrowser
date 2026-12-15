/**
 * 운영자 금고 (ABR-024). 서버 기기에서, 서버가 떠 있을 때 쓴다:
 *
 *   npm run vault -- status                       금고 계정, 파일, 열림 여부, 열려 있으면 키 이름·사이트
 *   npm run vault -- unlock                       금고를 연다 — AUTORO_VAULT_TTL(기본 30일)이 지나거나 재시작하면 다시 잠긴다
 *   npm run vault -- set <key> [--site <origin>]  키를 넣거나 바꾼다. 첫 set이 금고 파일과 암호문구를 정한다
 *   npm run vault -- rm <key>                     키를 지운다
 *
 * 키는 `그룹.대상.항목`이다 (예: coupang.login.id --site https://www.coupang.com, card.personal.number). `--site`는
 * `.login.id`·`.login.password`·`.pay.pin`에 있어야 하고, 없는 키는 어느 사이트에서나 넣는다. 타입·라벨·grant 체크는
 * 금고 화면에서 고른다 — 여기서는 기본값(text, `.pay.pin`만 grant)이다.
 * 암호문구와 값은 숨김 입력으로만 받아 루프백의 서버(/vault/*)로 넘긴다. 파일을 읽고 쓰는 것은 서버다 — 열린 금고가
 * 그 프로세스 메모리에 있다.
 */

import { closePrompt, promptHidden } from './prompt.js';

const server = `http://127.0.0.1:${process.env['AUTORO_PORT'] ?? 9440}`;

type Status = { ok: true; account: string; exists: boolean; open: boolean; lockAt: number | null; keys: Array<{ name: string; type: string; grant: boolean; site: string | null }> };
type Reply = { ok: boolean; error?: { code: string; message: string } };

function usage(): never {
  console.error('usage: npm run vault -- status | unlock | set <key> [--site <origin>] | rm <key>');
  process.exit(2);
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

async function call(path: string, body?: Record<string, unknown>): Promise<Reply> {
  let res: Response;
  try {
    res = await fetch(`${server}${path}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    fail(`서버가 응답하지 않는다 (${server}) — 예약 작업 "AutoroBrowser Server"가 떠 있는지 확인`);
  }
  return (await res.json()) as Reply;
}

function check(reply: Reply): void {
  if (!reply.ok) fail(`실패: ${reply.error?.code ?? 'error'} — ${reply.error?.message ?? ''}`);
}

async function ask(question: string): Promise<string> {
  const line = await promptHidden(question);
  if (line === null || line.length === 0) fail('입력이 비었다 — 그만둔다');
  return line;
}

async function main(): Promise<void> {
  const [cmd, key, ...rest] = process.argv.slice(2);

  if (cmd === 'status') {
    const s = (await call('/vault/status')) as Reply & Partial<Status>;
    check(s);
    console.log(`account ${s.account} · file ${s.exists ? 'yes' : 'none yet'} · ${s.open ? `open until ${new Date(s.lockAt ?? 0).toLocaleString()}` : 'locked'}`);
    for (const k of s.keys ?? []) console.log(`  ${k.name}  ${k.site ?? 'any site'}${k.grant ? '  (pay grant)' : ''}`);
    return;
  }

  if (cmd === 'unlock') {
    check(await call('/vault/unlock', { passphrase: await ask('암호문구: ') }));
    console.log('ok: 금고를 열었다 — 서버가 재시작하면 다시 잠긴다 (배포 재시작은 이어진다)');
    return;
  }

  if (cmd === 'set') {
    const i = rest.indexOf('--site');
    const site = i >= 0 ? rest[i + 1] : null;
    if (!key || site === undefined) usage();
    const s = (await call('/vault/status')) as Reply & Partial<Status>;
    check(s);
    const passphrase = await ask(s.exists ? '암호문구: ' : '새 금고의 암호문구 (8자 이상, 어디에도 저장되지 않는다): ');
    if (!s.exists && (await ask('한 번 더: ')) !== passphrase) fail('두 암호문구가 다르다 — 그만둔다');
    const value = await ask(`${key}의 값: `);
    check(await call('/vault/set', { passphrase, entries: [{ key, value, site }] }));
    console.log(`ok: ${key} (${site ?? 'any site'}) 저장 — 금고가 열려 있다`);
    return;
  }

  if (cmd === 'rm') {
    if (!key) usage();
    check(await call('/vault/rm', { passphrase: await ask('암호문구: '), key }));
    console.log(`ok: ${key} 삭제`);
    return;
  }

  usage();
}

main().then(closePrompt, (e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
