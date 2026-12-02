/**
 * 계정에 붙는 작은 기록 — 로그인 계정의 user_metadata에 저장한다(서버 테이블을 새로 만들지 않는다).
 *
 * 쓰는 곳
 *   · 온보딩(환영 안내·가이드를 이미 봤는지) — onboarding.ts
 *   · 채팅을 어디까지 읽었는지 — chat.ts
 *
 * 왜: 예전엔 localStorage에만 있어 기기·브라우저를 바꾸거나 저장소가 지워지면 가이드가 다시 뜨고
 *     채팅이 전부 안 읽은 것으로 보였다. 계정에 두면 어느 기기에서 로그인해도 이어진다.
 *     기기 기록(localStorage)도 그대로 두고 둘을 합쳐 쓴다 — 서버 저장이 실패해도 그 기기에선 유지된다.
 *
 * 쓰기는 키별로 잠깐 모았다가 한 번에 보낸다(채팅이 몰려와도 요청이 쏟아지지 않게).
 */

import { supabase } from '../supabase';
import { store } from '../store';

export function readUserMeta<T>(key: string): T | null {
  const meta = store.get('user')?.user_metadata as Record<string, unknown> | undefined;
  return (meta?.[key] as T | undefined) ?? null;
}

const queued = new Map<string, unknown>();
let timer: ReturnType<typeof setTimeout> | null = null;

/** 계정 기록에 쓴다 — 실패해도 조용히 넘어간다(그 기기 기록은 남아 있다) */
export function writeUserMeta(key: string, value: unknown): void {
  const user = store.get('user');
  if (!user) return;
  // 같은 탭에서 바로 다시 읽어도 새 값이 보이게 미리 반영한다
  user.user_metadata = { ...(user.user_metadata ?? {}), [key]: value };
  queued.set(key, value);
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    const data = Object.fromEntries(queued);
    queued.clear();
    supabase.auth.updateUser({ data }).catch(() => undefined);
  }, 1500);
}

let refreshed: Promise<void> | null = null;

/**
 * 저장된 로그인 세션의 metadata는 다른 기기에서 바꾼 값을 모를 수 있다 — 한 번만 서버에서 새로 받는다.
 * 오래 걸리면 기다리지 않는다.
 */
export function refreshUserMeta(): Promise<void> {
  if (!refreshed) {
    refreshed = Promise.race([
      supabase.auth.getUser().then(({ data }) => {
        const cur = store.get('user');
        if (data.user && cur && data.user.id === cur.id) {
          cur.user_metadata = { ...(data.user.user_metadata ?? {}), ...pendingValues() };
        }
      }).catch(() => undefined),
      new Promise<void>((r) => setTimeout(r, 2500)),
    ]);
  }
  return refreshed;
}

function pendingValues(): Record<string, unknown> {
  return Object.fromEntries(queued);
}
