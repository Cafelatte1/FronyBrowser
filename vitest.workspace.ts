/**
 * 테스트 3계층 (FWL-019):
 *   unit         브라우저·디스크·네트워크 없음. 초 단위. 대부분의 회귀는 여기 산다
 *   integration  실브라우저·실제 HTTP 서버 프로세스. 분 단위. snapshot.test(규칙 1)는 절대 skip 금지
 *   live         실사이트 (리포에 없음). AUTORO_LIVE=1 + 로컬에서 띄운 HTTP 서버
 */
import { defineWorkspace } from 'vitest/config';

const live = process.env['AUTORO_LIVE'] === '1';

export default defineWorkspace([
  { test: { name: 'unit', include: ['backend/test/unit/**/*.test.ts'], environment: 'node' } },
  { test: { name: 'integration', include: ['backend/test/integration/**/*.test.ts'], environment: 'node' } },
  ...(live
    ? [{ test: { name: 'live', include: ['backend/test/live/**/*.test.ts'], environment: 'node', testTimeout: 120_000 } }]
    : []),
]);
