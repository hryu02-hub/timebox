# 타임박스 플래너

Brain Dump → Top 3 → 타임박스 → 회고 순서로 하루를 설계하는 웹앱이에요.
PC 브라우저와 안드로이드 폰(앱으로 설치)에서 함께 쓰고, Supabase로 동기화해요.

```
timebox/
├─ index.html            화면
├─ styles.css            디자인 (라이트/다크 자동)
├─ app.js                기능 + 동기화
├─ config.js             ← Supabase URL/키를 넣는 곳
├─ sw.js                 오프라인 지원
├─ manifest.webmanifest  앱 설치 정보
├─ icons/                앱 아이콘
├─ supabase.sql          ← Supabase에서 한 번 실행할 SQL
└─ serve.ps1             PC에서 테스트용 로컬 서버
```

---

## 1. 일단 PC에서 써보기 (동기화 없이)

PowerShell에서 이 폴더로 이동해서:

```powershell
powershell -ExecutionPolicy Bypass -File serve.ps1
```

브라우저에서 http://localhost:8765 를 열면 돼요. 이 상태에서는 기록이 **그 브라우저에만** 저장돼요.

---

## 2. 동기화 설정 (Supabase, 무료)

PC와 폰이 같은 기록을 보려면 한 번만 설정하면 돼요. 약 10분 걸려요.

1. https://supabase.com 에 가입하고 **New project**를 만들어요.
   (이름은 아무거나, 지역은 `Northeast Asia (Seoul)` 추천, DB 비밀번호는 잘 보관)
2. 왼쪽 메뉴 **SQL Editor** → **New query** → `supabase.sql` 내용을 전부 붙여넣고 **Run**.
   "Success" 가 나오면 끝이에요.
3. 왼쪽 메뉴 **Project Settings** → **API Keys**(또는 **API**)에서 두 값을 복사해요.
   - **Project URL**: `https://xxxx.supabase.co`
   - **anon public** 키 또는 **publishable** 키 (`sb_publishable_...`)
   - ⚠️ `service_role` / `secret` 키는 **절대 사용하지 마세요.**
4. `config.js`에 붙여넣어요.
   ```js
   window.TIMEBOX_CONFIG = {
     supabaseUrl: 'https://xxxx.supabase.co',
     supabaseKey: 'sb_publishable_xxxx',
   };
   ```
5. (선택, 추천) **Authentication** → **Sign In / Providers** → **Email**에서
   **Confirm email**을 끄면 메일 인증 없이 바로 가입할 수 있어요. 혼자 쓰는 앱이라면 꺼도 괜찮아요.
   켜두려면 3번 배포 후 **Authentication → URL Configuration**의 **Site URL**을 배포 주소로 바꿔주세요.
6. 앱의 ⚙ 설정 → **처음이면 가입** → 이후 **로그인**.
   상단의 점이 🟢 초록색이면 동기화 중이에요.

> anon/publishable 키는 원래 앱에 공개되는 키예요. 데이터는 로그인 + RLS 정책으로
> **본인 기록만** 읽고 쓸 수 있게 막혀 있어요.

---

## 3. 인터넷에 올리기 (폰에서 쓰려면 필요)

폰에서 앱으로 설치하려면 `https://` 주소가 있어야 해요. 무료 방법 두 가지:

### A. Netlify Drop (가장 쉬움)
1. https://app.netlify.com/drop 접속 → 가입/로그인
2. `timebox` 폴더를 통째로 드래그해서 놓기
3. 나온 주소(`https://xxxx.netlify.app`)가 앱 주소예요. Site settings에서 이름을 바꿀 수 있어요.
4. 수정한 뒤에는 Deploys 탭에 폴더를 다시 드래그하면 업데이트돼요.

### B. GitHub Pages
1. GitHub에 저장소를 만들고 `timebox` 폴더 내용을 올려요.
2. 저장소 **Settings → Pages → Branch: main / (root)** 선택 → Save
3. `https://<아이디>.github.io/<저장소>/` 가 앱 주소예요.

---

## 4. 폰에 설치하기 (안드로이드)

### 방법 1: 크롬으로 설치 (추천)
1. 폰 크롬에서 앱 주소 열기
2. 오른쪽 위 ⋮ → **앱 설치** (또는 **홈 화면에 추가** → 설치)
3. 앱 서랍에 아이콘이 생기고, 일반 앱처럼 전체 화면으로 열려요.
   (크롬이 내부적으로 APK를 만들어 설치하는 방식이에요. 업데이트도 자동이에요.)

### 방법 2: APK 파일로 만들기
1. https://www.pwabuilder.com 에 앱 주소를 입력
2. **Package for stores → Android** → 다운로드한 zip 안의 `.apk`를 폰에 옮겨 설치
   (설치 시 "출처를 알 수 없는 앱 허용"이 필요해요)

PC에서는 크롬/엣지 주소창 오른쪽의 **설치** 아이콘을 누르면 PC 앱처럼 쓸 수 있어요.

---

## 5. 구글 캘린더 일정 함께 보기 (선택)

구글 캘린더 일정을 타임박스에 **읽기 전용**으로 겹쳐 보여줘요. 내 구글 계정 안에서 도는
작은 Apps Script가 캘린더를 읽어 앱에 전달하는 방식이라, Google Cloud 설정이나 재로그인이 필요 없어요.

1. 앱 ⚙ 설정 → **구글 캘린더** → **코드 복사** (이 앱 전용 비밀 키가 들어 있어요)
2. https://script.google.com/home/projects/create 에서 새 프로젝트 → 기존 코드를 지우고 붙여넣기 → 저장
3. **배포 → 새 배포 → 유형 선택(⚙) → 웹 앱**
   - 실행 계정: **나**
   - 액세스 권한이 있는 사용자: **모든 사용자**
   - 배포 → 권한 검토 → 계정 선택 → "Google에서 확인하지 않은 앱" 화면이면 **고급 → (프로젝트 이름)(으)로 이동** → 허용
     (내가 만든 스크립트라서 나오는 안내예요)
4. 나온 **웹 앱 URL**(`https://script.google.com/macros/s/…/exec`)을 앱에 붙여넣고 **연결**

- 연결 정보는 Supabase에 저장돼서 PC·폰 중 한 곳에서만 하면 돼요.
- "모든 사용자"로 배포해도 **비밀 키가 없으면 아무것도 읽을 수 없어요.**
  키가 노출된 것 같으면 연결 해제 후 설정의 코드를 새로 만들어 다시 배포하세요.
- 캘린더 앱에서 체크해 둔(표시 중인) 캘린더의 일정만 가져오고, 거절한 초대는 빼요.
- 일정 칩을 누르면 빈 칸에 일정 이름이 채워져요. 일정은 5분마다/앱을 다시 열 때 새로고침돼요.

---

## 사용법

- **계획 탭**: Brain Dump에 떠오르는 걸 다 적고, 중요한 3개를 ★로 Top 3에 올려요.
  `↩ 전날 못 끝낸 일 가져오기`로 어제 미완료 항목을 불러올 수 있어요.
- **타임박스 탭**: 시간 칸에 할 일을 적어요. 입력할 때 Top 3/Brain Dump 항목이 자동완성으로 떠요.
  Top 3와 같은 이름이면 왼쪽에 색 막대가 붙어요. 지금 시간 칸은 파란색으로 표시돼요.
- **회고 탭**: 만족도(1~5)와 회고를 적어요.
- 날짜를 누르면 달력이 열려요. ‹ › 로 어제/내일 이동.
- ⚙ 설정: 시간 범위(시작/끝), 단위(15/30/60분), 동기화 로그인, 백업 내보내기/가져오기.

## 동기화 동작 방식

- 모든 입력은 **먼저 기기에 저장**되고 1초 뒤 서버로 올라가요. 오프라인이어도 쓸 수 있고,
  연결되면 자동으로 올라가요.
- 같은 날짜를 두 기기에서 고쳤다면 **마지막으로 수정한 쪽**이 남아요.
- 앱을 다시 열거나 화면으로 돌아오면 최신 내용을 받아와요.
