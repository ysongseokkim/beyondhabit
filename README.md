# Beyond Habit

스스로 건 약속을 매일 자동으로 판정하고, **못 지킨 날에만** 미리 정해 둔 금액을 안티 기부로 결제하는 자기관리 서비스입니다.

- 돈을 미리 받지 않습니다. 카드만 등록하고, 실패한 날에만 결제합니다.
- 판정은 사람이 아니라 규칙이 합니다. 운영자도 판정과 결제를 바꿀 수 없습니다.
- 회사 수익은 구독료로만 냅니다. 결제된 페널티는 회사가 보유하지 않고 전액 안티 기부처로 갑니다.
- 구독 회원은 돈 대신(또는 돈과 함께) **증인 메일** 페널티를 쓸 수 있습니다. 실패한 날, 미리 수락한 증인에게 사용자가 확정한 메일이 자동으로 갑니다.

> 현재 상태: **MVP 뼈대**입니다. 테스트 결제(토스페이먼츠 테스트 키) 기준으로 동작하도록 만들었고, 실제 출시 전에는 아래 [출시 전 확인할 것](#출시-전-확인할-것)을 반드시 처리해야 합니다.

## 구조

```
apps/
  mobile/          Expo(React Native) 앱: 로그인, 카드 등록, 약속 만들기, 사진 인증, 판정 기록
  billing-web/     정적 페이지: 카드 등록(index.html), 증인 수락·거절·그만두기(witness.html)
supabase/
  migrations/      DB 스키마: 규칙 고정, 추가만 가능한 기록, 해시 체인, RLS, 예약 작업
  functions/
    _shared/       판정 규칙·템플릿·서명(앱과 서버가 함께 씀)
    judge-daily/   매일 판정 + 판정 서명
    charge-penalties/  서명 확인 후 실패 판정만 자동결제
    issue-billing-key/ 카드 등록 후 빌링키 발급·저장
    invite-witness/    증인 초대 메일(구독 전용)
    witness-respond/   증인 수락·거절·그만두기(증인 링크 토큰으로만)
    notify-witnesses/  서명된 실패 판정에 증인 메일 발송
    submit-proof/      인증 기록(인증 코드·중복 사진·장소 반경 확인 후)
  seed.sql         로컬용 예시 안티 기부처
tests/             판정 규칙 테스트(node --test)
```

## 하루가 돌아가는 방식

1. 사용자가 과제(약속)를 만들면 규칙이 고정되고 규칙 지문(`rules_hash`)이 남습니다.
2. 사용자는 앱 안에서 사진을 찍어 인증합니다. 수신 시각은 서버가 정합니다([사진 인증 위조 방지](#사진-인증-위조-방지) 참고).
3. 매일 03:10·06:10 KST에 `judge-daily`가 인증 마감이 지난 날을 판정합니다.
   - 기준 달성 → 성공 / 휴식권 → 휴식 / 서버 장애와 겹친 실패 → 자동 면제 / 그 외 → 실패
4. 판정은 `judgments`에 **추가만** 되고, 앞 기록의 해시를 이어 붙여 체인을 만듭니다. 판정 함수만 가진 키로 서명합니다.
5. 07:00 KST에 `charge-penalties`가 체인을 검증하고, 서명이 맞고 정정되지 않은 실패 판정만 결제합니다. 체인이 깨져 있으면 아무것도 결제하지 않습니다.
6. 이의신청이 받아들여지면 운영자 **2명**이 승인해 정정 기록을 추가합니다. 정정은 실패 → 면제 방향만 가능합니다.

## 증인 메일 페널티(구독 전용)

1. 사용자가 증인(상사, 부모님, 멘토 등)을 초대합니다. **증인이 수락해야만** 대상이 되고, 증인은 언제든 그만둘 수 있습니다. 수락·거절·그만두기는 증인 본인 링크로만 바뀝니다.
2. 약속을 만들 때 **실제로 나갈 메일 전체(제목·본문·하단 안내)를 미리 보여 주고 동의**를 받습니다. 앱 미리보기와 서버 발송이 같은 함수(`_shared/witness.ts`)를 써서 내용이 똑같습니다.
3. 확정한 본문·증인은 시작 후 바꿀 수 없습니다. 발송은 서명된 실패 판정에만, 증인 1명당 하루 한 통까지 09:00 KST에 자동으로 나갑니다.
4. 욕설·비하·선정적 표현과 링크는 앱과 DB 양쪽에서 막습니다(`_shared/moderation.ts`, `blocked_terms`). 단어 목록은 1차 필터라 문맥상 모욕은 다음 단계에서 AI 검토로 보완합니다.
5. 페널티는 돈, 증인 메일, 또는 둘 다 고를 수 있습니다. 돈 없이 메일만 고르면 결제는 일어나지 않습니다.

## 사진 인증 위조 방지

1. **인증 코드**: "사진으로 인증하기"를 누르면 서버가 숫자 4자리를 발급합니다. 종이에 적어 사진에 함께 담습니다. 코드는 10분 동안 한 번만 쓸 수 있어서 미리 찍어 둔 사진을 쓸 수 없습니다(하루 30번까지 발급).
2. **중복 사진 검사**: 서버(`submit-proof`)가 사진의 차이 해시(dHash, `_shared/imagehash.ts`)를 계산해 내 예전 인증 사진과 비교합니다. 다시 저장·압축하거나 살짝 잘라도 잡히고, 다른 사람 사진과 완전히 같아도 막습니다.
3. **바로 알려 주기**: 문제가 있으면 기록 전에 바로 알려 주어 마감 전에 다시 찍을 수 있습니다. 애매한 사진 때문에 실패 판정이 나지 않게 하려는 것입니다.
4. 앱은 `proofs`에 직접 쓸 수 없고, 코드·해시가 없는 사진 인증은 DB가 거절합니다. 발급된 코드는 서버 키로도 고칠 수 없습니다.
5. 다음 단계: 사진 속 코드를 AI로 읽어 확인, 화면을 다시 찍은 사진 판별, 기기 무결성 확인(Play Integrity·App Attest).

## 장소 체크인(위치 인증)

1. "장소 가기" 약속을 만들 때 장소를 정합니다. 지금 있는 곳으로 정하거나 주소로 찾고(휴대폰 기본 지오코더, API 키 불필요), 반경(100·200·300m)과 체크인 방법(위치만 / 위치 + 사진)을 고릅니다. 시작 후에는 바꿀 수 없습니다.
2. 체크인 버튼을 누를 때만 위치를 한 번 읽습니다(백그라운드 추적 없음). 서버가 등록 장소와의 거리를 계산하고(`_shared/geo.ts`), 원래 좌표는 저장하지 않고 거리만 남깁니다.
3. 첫 체크인 ~ 마지막 체크인 간격이 정한 시간(0~240분) 이상이면 성공입니다. 0분이면 도착만 확인합니다.
4. 위치 오차가 100m를 넘거나 반경 밖이면 실패가 아니라 바로 "다시 시도"를 안내합니다. GPS 오차는 50m까지 사용자에게 유리하게 봐 줍니다. 안드로이드가 가짜 위치로 표시하면 거절합니다.
5. 체크인도 10분짜리 인증 코드에 묶여 있어 미리 만들어 둔 요청을 쓸 수 없습니다.

## 조작 방지 장치

| 장치 | 구현 위치 |
|---|---|
| 시작 후 규칙·기간·기부처 변경 금지, 변경은 7일 뒤 적용 | `pacts_before_update`, `pact_rule_changes` |
| 무리한 목표·금액 차단(앱 우회해도 DB에서 막음) | `valid_pact_rules`, `_shared/templates.ts` |
| 판정·증거·서명·정정 수정/삭제 금지(서버 키 포함) | `forbid_mutation` 트리거 + 권한 회수 |
| 판정 해시 체인과 검증 함수 | `judgments_chain`, `verify_judgment_chain()` |
| 서명된 판정만 결제, 같은 판정 중복 결제 방지 | `_shared/signing.ts`, `penalty_charges.order_id` unique, Idempotency-Key |
| 정정은 유리한 방향만, 2인 승인 | `judgment_corrections` 제약·트리거 |

## 시작하기

### 1) Supabase

```bash
npx supabase init            # config.toml 생성(기존 migrations는 그대로 둠)
npx supabase start           # 로컬 실행(Docker 필요)
npx supabase db reset        # migrations + seed 적용
```

클라우드에 올릴 때는 서울 리전(ap-northeast-2)으로 프로젝트를 만들고:

```bash
npx supabase link --project-ref <project-ref>
npx supabase db push
cp supabase/functions/.env.example supabase/functions/.env   # 값 채우기
npx supabase secrets set --env-file supabase/functions/.env
npx supabase functions deploy judge-daily --no-verify-jwt
npx supabase functions deploy charge-penalties --no-verify-jwt
npx supabase functions deploy issue-billing-key
npx supabase functions deploy submit-proof
```

`judge-daily`, `charge-penalties`는 로그인 토큰 대신 `x-cron-secret` 헤더로 보호합니다. 예약 작업은 `20261129000003_schedule.sql` 위쪽 주석대로 pg_cron·pg_net을 켜고 Vault에 `project_url`, `cron_secret`을 넣어야 동작합니다.

### 2) 카드 등록 페이지

`apps/billing-web/index.html`의 `CLIENT_KEY`에 토스페이먼츠 **테스트 클라이언트 키**를 넣고, 정적 호스팅(Vercel, Netlify, GitHub Pages 등)에 올립니다. 시크릿 키는 절대 이 파일에 넣지 않습니다.

### 3) 앱

```bash
cd apps/mobile
cp .env.example .env         # Supabase URL·anon key, 카드 등록 페이지 주소
npm install
npx expo start
```

앱 아이콘은 아직 넣지 않았습니다(Expo 기본 아이콘 사용). `apps/mobile/assets/`에 이미지를 넣고 `app.json`의 `icon`에 연결하세요. `package-lock.json`은 처음 `npm install` 때 생성됩니다.

카메라를 쓰므로 실제 기기에서 확인하세요. 네이티브 모듈이 추가되면 Expo Go 대신 개발 빌드(`npx expo run:android` 또는 `npx eas-cli build --profile development`)가 필요할 수 있습니다.

### 4) 테스트

```bash
npm test                     # 판정 규칙·증인 메일·사진 해시 테스트
npm run typecheck:mobile     # 앱 타입 검사
```

## 출시 전 확인할 것

- **법률 검토**: 사행성, 선불전자지급수단 해당 여부, 기부금품법(페널티를 회사가 받아 기부처에 전달하는 구조는 모집 등록 대상이 될 수 있음), 보험업법상 명칭('보험' 표기 금지).
- **결제 구조(원칙: 회사는 페널티 돈을 보유하지 않음)**: 지금은 테스트용으로 페널티를 우리 가맹점이 결제받습니다. 실제로는 기부단체가 직접 결제를 받는 구조 또는 PG 지급대행 방식을 PG사·변호사와 정해야 합니다.
- **증인 메일**: 발송 도메인 인증(SPF·DKIM), 수신 거부 처리, 정보통신망법상 전송 기준 확인. 구독 결제 연동(지금은 `subscriptions` 상태만 관리).
- **위치정보**: 개인위치정보를 쓰므로 방송통신위원회에 위치기반서비스사업 신고가 필요합니다(소상공인·1인 창조기업은 사업 개시 후 1개월 안). 개인위치정보 이용약관·동의, 동의 철회 처리, 이용·제공 사실 확인자료 보관 기준을 갖춰야 합니다.
- **개인정보**: 건강 데이터·사진 별도 동의, 처리방침, 국외 이전 고지(해외 AI API를 쓰는 경우).
- **자동화된 결정 설명**: 사용자가 요청하면 판정 기준과 근거를 설명할 수 있어야 합니다(개인정보보호법 제37조의2). 판정 기록 화면과 이의신청이 그 출발점입니다.
- **앱스토어 정책**: 페널티 결제를 앱 밖 결제로 처리할 수 있는지 확인.
- **서명 키**: HMAC(`JUDGE_SIGNING_KEY`)를 AWS KMS 비대칭 키로 바꾸고, 판정 해시를 외부 타임스탬프에 매일 기록.

## 다음 단계

- 건강 앱(HealthKit·Health Connect)·GitHub 자동 연동(지금은 앱 안 사진으로 대체)
- AI 사진 1차 판정과 이의신청 처리용 운영자 화면
- 이미 결제된 판정이 정정됐을 때 환불 처리
- 팀 공동 목표(허들 크루), 구독 결제
