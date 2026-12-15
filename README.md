# 📖 오늘의 큐티 — 은호·소이 부부 전용

미니앱 **오늘의 큐티**를 그대로 옮긴 부부 전용 웹앱입니다.
화면·색·구성·기능은 미니앱과 같고, 달라진 것은 세 가지입니다.

1. **폰을 바꿔도, 소이 님 폰에서도 같은 기록** — 기도제목 · 감사·고백 · 묵상 메모가
   Supabase로 오가고, 큐티 완료 · 성경 읽은 장수 · 가정예배는 **우리 구역(cell-qt)** 과
   같은 표를 써서 두 앱이 늘 같은 값을 봅니다.
2. **홈 화면 앱(PWA)** — 아이폰 사파리에서 열고 *홈 화면에 추가*하면 앱처럼 뜹니다.
3. **부부 전용 잠금(1005)** — 한 번 넣으면 그 기기에서는 다시 묻지 않습니다.

- 주소: <https://dmsgh5634-cell.github.io/couple-qt/>
- 리포: <https://github.com/dmsgh5634-cell/couple-qt>

---

## 1. 처음 한 번 — Supabase에 표 만들고 기록 옮기기

1. <https://supabase.com/dashboard> → 프로젝트(**uvnytxxzkwptwgvstbwp**) → **SQL Editor**
2. 이 리포의 [`schema_and_migrate.sql`](schema_and_migrate.sql) 전체를 붙여 넣고 **Run**
3. 맨 아래 확인 결과가 이렇게 나오면 성공입니다.

   | 표 | 줄 |
   |---|---|
   | couple_qt_notes | 9 |
   | couple_prayers | 5 |
   | couple_journals | 6 |

   (미니앱에 있던 묵상 메모 9일치 · 적용 체크 27개 · 퀴즈 답 14개 · 기도제목 5개 ·
   감사·고백 6개가 옮겨집니다. 여러 번 실행해도 이미 있는 줄은 건드리지 않습니다.)

이 스크립트를 아직 실행하지 않아도 앱은 열립니다. 다만 그동안은 기록이 **이 폰에만**
저장되고, 화면 아래에 무엇을 하면 되는지 안내가 뜹니다.

## 2. 폰에 앱처럼 올리기

- **아이폰(사파리)**: 주소를 열고 → 공유 → **홈 화면에 추가**
- 잠금 번호는 **1005**입니다. 한 번 넣으면 그 폰에서는 다시 묻지 않습니다.
  (`?lock=1` 을 붙이면 잠금 화면부터, `?lock=0` 은 잠금 없이 확인할 때)

## 3. 무엇이 어디에 저장되나

| 화면 | 저장 위치 | 다른 사람에게 |
|---|---|---|
| 큐티 완료 · 성경 읽은 장 · 가정예배 | Supabase `daily_checks` (우리 구역과 같은 표) | 구역 웹앱에도 그대로 보임 |
| 한 줄 묵상 메모 · 적용 체크 · 퀴즈 답 | `couple_qt_notes` | 소이 님과 함께 |
| 기도제목 | `couple_prayers` | 소이 님과 함께 |
| 감사 · 고백 · 한 줄 기도 | `couple_journals` | 소이 님과 함께 |
| 듣던 위치 · 화면 설정 | 이 폰(localStorage) | 나만 |

Supabase 요청에는 우리 구역과 같은 번호 헤더(`x-cell-code: 1004`)를 싣습니다.
그래서 cell-qt 에서 `passcode_rls.sql`(DB 잠금)을 실행해 두어도 동기화가 끊기지 않습니다.
부부 표(`couple_*`)도 같은 번호를 실은 요청만 통과합니다.

## 4. 자료 (매일 늘리기)

```
data/qt/YYYY-MM-DD.json      그날의 큐티 (말씀·퀴즈·해설·교훈·적용·기도)
data/qt/index.json           위 파일들의 날짜 목록
data/bible/YYYY-MM-DD.json   그날의 성경 5장 (현대어 · 개역개정)
data/bible/index.json        날짜 목록
audio/qt-YYYY-MM-DD.mp3      그날의 큐티 음성
js/chapters.js               음성의 단계별 시작·끝 시간 (QT_AUDIO_CUES)
```

새 날짜를 올리려면 JSON 두 개(`data/qt`, `data/bible`)와 `index.json`의 날짜만 더하면
됩니다. 파일이 없는 날짜는 달력에서 회색으로 보이고, 화면은 그대로 뜹니다.

## 5. 파일 구성

```
index.html     화면 (미니앱 오늘의 큐티와 같은 CSS·구성)
js/config.js   Supabase 주소 · 화면 잠금(1005) · DB 번호(1004)
js/lock.js     부부 전용 잠금
js/content.js  큐티·성경 자료 받기
js/sync.js     큐티 완료·성경 장수·가정예배 ↔ 우리 구역
js/couple-db.js 기도제목·감사·고백·묵상 메모 ↔ couple_* 표
manifest.json  홈 화면 앱 설정
sw.js          인터넷 없을 때 화면 띄우기
schema.sql     표 만들기 (공개 · 개인 기록 없음)
```

## 6. 문제가 생기면

- **기도제목이 안 보여요** → 1번 SQL을 아직 실행하지 않았을 수 있습니다. 화면 아래 안내를 확인하세요.
- **다른 폰에서 체크가 안 맞아요** → `js/config.js`의 `CELL_CODE`(1004)와
  cell-qt `passcode_rls.sql`의 번호가 같은지 확인하세요.
- **화면이 옛 버전이에요** → 아래로 당겨 새로고침, 또는 홈 화면 앱을 지우고 다시 추가.
