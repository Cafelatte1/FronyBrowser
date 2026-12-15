/**
 * egress 컨텍스트 조립. scrubEntries는 호출 계정 금고의 값에서 만든다. 금고는 연결·잠금에 따라 바뀌므로
 * 캐시하지 않는다 — 요청마다 만드는 비용이 무시할 만하다. 금고가 열려 있지 않으면 지울 값도 없다.
 */

import type { Audit, ScrubEntry, Vault } from '@autoro/core';
import { toScrubEntry } from '@autoro/core';
import type { EgressContext } from './egress.js';

export function scrubEntriesOf(vault: Vault | undefined): ReadonlyArray<ScrubEntry> {
  return [...(vault?.live() ?? [])].map(([key, e]) => toScrubEntry(key, e.value, e.type));
}

export function egressContext(
  vault: Vault | undefined,
  audit: Audit,
  handler: string,
  url: string | null,
): EgressContext {
  return {
    handler,
    url,
    scrubEntries: scrubEntriesOf(vault),
    onScrubHit(hit) {
      // 히트는 규칙 1이 못 막은 경로가 있다는 설계 결함 알람이다 (12절).
      // URL은 origin만 남긴다 — navigate의 히트는 응답의 URL에 값이 있었다는 뜻이고, 호출자가 보낸 URL에도 그 값이 있을 수 있다 (규칙 5, ABR-034)
      audit.append({
        evt: 'scrub_hit',
        sid: null,
        client: null,
        traceId: null,
        origin: originOf(hit.url),
        handler: hit.handler,
        key: hit.key,
        count: hit.count,
      });
    },
  };
}

function originOf(url: string | null): string | null {
  if (url === null) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}
