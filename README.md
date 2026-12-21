# 내 상자 · My Box

두 기기에서 같은 페이지를 열어 연결번호로 짝을 이룬 뒤 문자를 주고받는 개인용 도구입니다. 웹 화면 이용에는 계정이 필요하지 않습니다. 첫 구현에는 한글 반응형 화면, 연결 승인, 양방향 문자 전송과 복사, 연결 종료가 들어 있습니다. 파일 전송과 QR 연결은 이후 단계입니다.

## 로컬에서 실행하기

Node.js 22 이상과 최신 브라우저를 사용합니다. 별도의 패키지 설치는 필요하지 않습니다. 이 폴더에서 다음 명령을 실행하고 [로컬 My Box](http://127.0.0.1:8787/)를 브라우저 탭 두 개에서 엽니다.

```powershell
node server.mjs
```

1. 첫 번째 탭에서 **연결번호 만들기**를 누릅니다. 표시된 10자리 번호는 발급 후 5분 동안 유효합니다.
2. 두 번째 탭에서 번호를 입력하고 **연결 요청**을 누릅니다. 승인 전에는 양쪽의 문자 입력과 전송이 잠겨 있어야 합니다.
3. 두 화면의 6자리 기기 확인번호가 같으면 첫 번째 탭에서 **연결 승인**을 누릅니다. 요청은 최대 45초 동안 대기합니다.
4. 양쪽에 **연결됨**이 표시되면 줄바꿈을 포함한 문자를 서로 보내고 **문자 복사**를 눌러 비교합니다. 문자 한 건은 최대 4,000자이며 화면에는 최근 받은 문자 20건을 표시합니다.
5. 한쪽에서 **연결 종료 및 화면 초기화**를 누릅니다. 양쪽에서 연결과 받은 문자가 사라지고 작성 중이던 문자도 지워져야 합니다. 승인에 사용한 연결번호로는 다시 연결할 수 없습니다.

시험용 API 검사는 이 폴더에서 `node --test server.test.mjs`로 실행합니다. 승인 전 연결 정보 차단, 만료와 거절, 이미 사용한 번호의 재사용 거부, 반복 요청 제한, 허용된 웹 출처를 검사합니다.

초기 시험에서는 API 검사 3개가 통과했습니다. 기본 설정의 Edge 탭 두 개를 사용해 PC 폭과 휴대폰 폭에서 화면을 확인하고, 승인 전 입력 잠금, 양방향 전송, 4,000자 전송, 클립보드 복사와 양쪽 초기화를 확인했습니다. 문자 본문이 중개 API 요청에 포함되지 않는 것도 확인했습니다. 이 브라우저 시험은 한 컴퓨터에서 실행했습니다.

신뢰할 수 있는 같은 와이파이에서 실기기를 시험하려면 PowerShell에서 `$env:HOST = '0.0.0.0'`을 설정한 후 서버를 실행합니다. 두 기기에서 `http://<컴퓨터의 LAN IP>:8787/`를 열고 위 절차를 반복합니다. 이때 포트 8787에 대한 접근은 로컬 네트워크로 제한하고 테스트 문자만 사용하세요. 일부 휴대폰 브라우저에서는 HTTP 주소의 클립보드 접근을 제한하므로 필요하면 받은 문자를 길게 눌러 직접 복사합니다. 끝나면 `Ctrl+C`로 서버를 종료하고 `$env:HOST = '127.0.0.1'`로 되돌립니다.

## 통신과 개인정보

- GitHub Pages는 `index.html`, `styles.css`, `app.js`, `config.js` 같은 정적 파일을 제공합니다. Node.js 서버를 별도로 실행해 두 기기의 연결 정보를 중개합니다. [GitHub Pages 공식 문서](https://docs.github.com/en/pages/getting-started-with-github-pages/what-is-github-pages)
- 중개 서버는 무작위 연결번호와 역할별 임시 토큰을 발급합니다. 번호를 만든 기기가 승인한 후에만 WebRTC 연결 정보를 교환합니다. 1분 동안 IP별로 번호 생성은 8회, 연결 요청은 12회까지 가능하며 서버 전체 한도도 적용합니다. 같은 외부 IP를 공유하는 네트워크에서는 제한도 공유될 수 있습니다.
- 중개 서버에는 임시 토큰, 연결 상태와 WebRTC 연결 정보가 메모리에 잠시 남습니다. 연결 정보에는 IP 주소나 포트가 들어갈 수 있습니다. 양쪽 브라우저가 연결 완료를 알리면 삭제하며, 완료되지 않아도 연결 정보는 승인 후 60초에 만료됩니다.
- 문자 본문은 WebRTC DataChannel에서 DTLS로 암호화되어 전송됩니다. GitHub와 중개 서버로 본문을 보내는 경로가 없으며, 이 앱은 본문을 브라우저의 영구 저장소에 기록하지 않습니다. 인터넷에서 시험하거나 운영할 때는 신뢰할 수 있는 HTTPS 페이지와 중개 서버를 사용하세요. [MDN WebRTC DataChannel](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Using_data_channels)
- 복사한 문자는 기기 클립보드에 남을 수 있습니다. 공용 컴퓨터에서는 연결 종료와 탭 닫기를 마쳐도 기기의 악성 프로그램, 클립보드 기록 또는 다운로드 기록까지 보호할 수 없습니다.

## 인터넷 게시 구성

GitHub Pages에서 한글 화면을 열고, Render의 무료 웹 서비스에서 HTTPS 연결 정보를 중개하는 구성입니다. 두 기기는 같은 GitHub Pages 주소를 사용합니다. 인터넷 게시 및 외부 서비스 계정 개설은 사용자 확인 후 진행합니다.

1. 기존 GitHub Pages의 게시 브랜치와 폴더를 확인합니다. 게시 전에 중개 서버부터 가동하려면 준비한 소스를 Pages에서 게시하지 않는 별도 브랜치에 올립니다. Pages 게시 소스가 저장소 루트인 경우 `.nojekyll`과 함께 `index.html`, `styles.css`, `app.js`, `config.js`를 같은 폴더에 둡니다. [GitHub Pages 게시 소스 설정](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)
2. Render에서 이 저장소의 배포 브랜치를 연결합니다. `render.yaml`의 Blueprint를 사용하거나 웹 서비스를 직접 만들 수 있습니다. 직접 만드는 경우 런타임은 Node.js 24, 플랜은 Free, 빌드 명령은 `node --test server.test.mjs`, 시작 명령은 `node server.mjs`, 헬스 체크 경로는 `/healthz`로 설정합니다. 자동 배포는 끄고 인스턴스 한 개를 사용합니다. [Render 웹 서비스 설정](https://render.com/docs/web-services) · [Blueprint 설정](https://render.com/docs/blueprint-spec)
3. Render 환경변수에 `HOST=0.0.0.0`을 설정합니다. `PORT`는 Render가 지정합니다. `APP_ORIGIN`에는 GitHub Pages 주소의 출처를 넣습니다. 예를 들어 주소가 `https://<사용자>.github.io/my-box/`라면 출처는 `https://<사용자>.github.io`입니다. `STUN_URL=stun:stun.cloudflare.com:3478`은 기기의 인터넷 연결 경로를 찾는 데 사용합니다. [Cloudflare STUN 주소](https://developers.cloudflare.com/realtime/sfu/get-started/connection-patterns/)
4. Render 배포가 끝나면 HTTPS 중개 주소의 `/healthz`에서 `{"ok":true}` 응답을 확인합니다. `config.js`의 `signalingOrigin`에 중개 서버의 HTTPS 주소를 입력한 뒤 GitHub Pages에 게시합니다. 비밀키나 비밀번호는 공개 설정 파일에 넣지 않습니다. Render에서 이 구성을 실행하면 지정한 Pages 출처의 브라우저 요청만 허용합니다.
5. PC에서 인터넷에 연결하고 휴대폰에서는 와이파이를 끈 뒤 모바일 데이터를 켭니다. 양쪽에서 같은 GitHub Pages 주소를 열고 번호 발급, 승인, 양방향 문자 전송, 복사, 종료를 시험합니다. 첫 연결 요청에 응답이 없으면 중개 주소의 `/healthz`가 열리는지 확인하고 다시 시도합니다.

역방향 프록시 뒤에서는 기본 연결 시도 제한이 프록시 IP를 기준으로 적용될 수 있습니다. 서버가 검증된 프록시를 통해서만 접근 가능하고 프록시가 `X-Forwarded-For`를 채우는 방식을 확인한 경우에는 오른쪽에서 클라이언트 IP까지의 홉 수를 `TRUST_PROXY_HOPS`에 지정할 수 있습니다.

Render의 무료 웹 서비스는 중개 서버 운영 후보입니다. 운영자 계정이 필요하고 유휴 15분 후 절전, 재시작 시 약 1분 대기, 작업 공간별 월 750시간 한도가 있습니다. 대역폭과 빌드 사용량에도 한도가 있으며 결제수단 등록 여부에 따라 초과 시 정지되거나 요금이 붙을 수 있습니다. [Render 무료 플랜 문서](https://render.com/docs/free)

직접 연결이 막힐 때는 TURN 서버가 암호화된 패킷을 전달합니다. TURN 운영자는 접속 IP와 트래픽 양을 알 수 있습니다. Cloudflare Realtime의 관리형 TURN은 현재 SFU와 합산해 월 1,000GB 무료 송신량을 제공하며 초과분은 GB당 미화 0.05달러입니다. TURN을 추가할 경우 장기 비밀키를 서버에 두고 승인된 세션에만 짧은 유효기간의 자격증명을 발급하며, 요금 및 사용량 제한을 먼저 확인합니다. 현재 구현에는 TURN 연동이 포함되어 있지 않습니다. [Cloudflare Realtime 요금](https://developers.cloudflare.com/realtime/sfu/platform/pricing/) · [TURN 자격증명](https://developers.cloudflare.com/realtime/turn/generate-credentials/)
