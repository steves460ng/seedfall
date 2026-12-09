# Seedfall

브라우저에서 바로 하는 랜덤맵 둠라이크 FPS 프로토타입. 층마다 시드로 생성된 던전을 달리며 몬스터를 쏘고, 빨간 열쇠로 잠긴 문을 열어 출구로 내려간다.

**플레이:** https://steves460ng.github.io/seedfall/ (주소 끝에 `#시드`를 붙이면 같은 맵을 공유할 수 있다)

## 조작

| | 키보드 · 마우스 | 게임패드 |
|---|---|---|
| 이동 | WASD | 왼쪽 스틱 |
| 회전 | 마우스 / ←→ | 오른쪽 스틱 |
| 사격 | 클릭 / Ctrl | RT / RB |
| 문 열기 | E / Space | A / X |
| 무기 교체 | 1·2 / 휠 | Y / LB |
| 디버그 지도 | Tab / M | Back |
| 일시정지 | Esc / P | Start |

## 개발

```bash
npm run serve   # 로컬 서버
npm ci && npx playwright install chromium && npm test
```

구조와 작업 규칙은 [CLAUDE.md](CLAUDE.md) 참고. 그래픽과 사운드는 전부 코드로 생성하며 둠 원작 에셋은 쓰지 않는다.
