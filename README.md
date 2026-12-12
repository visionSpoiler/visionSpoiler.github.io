# 🚀 서버 파일 변경 → GitHub Pages 자동 배포 파이프라인

> 클라우드 서버에서 파일을 수정하면, 별도 조작 없이 **몇 초 안에 GitHub Pages에 반영**되는 CI/CD 파이프라인을 직접 설계하고 구축한 기록입니다.

![Ubuntu](https://img.shields.io/badge/Ubuntu-24.04-E95420?logo=ubuntu&logoColor=white)
![Naver Cloud](https://img.shields.io/badge/Naver_Cloud-Server-03C75A?logo=naver&logoColor=white)
![GitHub Actions](https://img.shields.io/badge/GitHub_Actions-CI%2FCD-2088FF?logo=githubactions&logoColor=white)
![GitHub Pages](https://img.shields.io/badge/GitHub_Pages-Hosting-222222?logo=github&logoColor=white)
![Bash](https://img.shields.io/badge/Bash-Script-4EAA25?logo=gnubash&logoColor=white)

---

## 📌 목차
1. [문제 정의](#-1-문제-정의)
2. [목표](#-2-목표)
3. [아키텍처](#-3-아키텍처)
4. [기술적 의사결정](#-4-기술적-의사결정)
5. [구현](#-5-구현)
6. [트러블슈팅](#-6-트러블슈팅)
7. [보안 고려사항](#-7-보안-고려사항)
8. [결과](#-8-결과)
9. [배운 점](#-9-배운-점)

---

## 🔍 1. 문제 정의

정적 웹페이지 파일(`index.html` 등)을 **네이버 클라우드 Ubuntu 서버**에서 관리하고 있었습니다. 그런데 이를 GitHub Pages에 반영하려면 매번 아래 과정을 손으로 반복해야 했습니다.

```
파일 수정 → git add → git commit → git push → 배포 확인
```

- 사소한 수정에도 같은 명령을 반복해야 했습니다.
- push를 깜빡하면 **서버와 실제 페이지의 내용이 달라졌습니다.**
- 예전에는 Jenkins 같은 CI 서버를 따로 운영해야 했지만, 작은 정적 사이트에 그만한 인프라를 두는 건 과했습니다.

> **"파일을 저장하는 것만으로 배포까지 끝낼 수는 없을까?"**

---

## 🎯 2. 목표

| 구분 | 요구사항 |
|---|---|
| 자동화 | 파일을 저장하면 사람 개입 없이 배포 |
| 범위 | 하위 폴더 전체 감시 (추가 · 수정 · 삭제 · 이름 변경) |
| 안정성 | 연속 저장, 네트워크 오류, 재부팅 상황에서도 누락 없이 동작 |
| 보안 | 서버가 침해되더라도 피해 범위 최소화 |
| 비용 | 별도 CI 서버 없이 무료 인프라 활용 |

---

## 🏗 3. 아키텍처

```mermaid
flowchart LR
    A[✏️ ~/site 파일 수정] --> B[👀 inotifywait<br/>변경 감지]
    B --> C[⏱ Debounce<br/>3초 대기]
    C --> D[📦 git add -A<br/>& commit]
    D --> E[🔄 pull --rebase<br/>& push]
    E --> F[⚙️ GitHub Actions<br/>자동 실행]
    F --> G[🌐 GitHub Pages<br/>배포 완료]

    subgraph Server["Naver Cloud · Ubuntu 24.04 (systemd 서비스)"]
        B
        C
        D
        E
    end

    subgraph GitHub
        F
        G
    end
```

**역할 분리**
- **서버:** 변경 감지와 push만 담당합니다. 배포 로직은 서버에 두지 않았습니다.
- **GitHub Actions:** push를 트리거로 빌드와 배포를 담당합니다.
- **GitHub Pages:** 정적 호스팅을 담당합니다. `username.github.io` 저장소를 써서 루트 주소로 서비스합니다.

---

## 🧭 4. 기술적 의사결정

### ① 변경 감지: `cron` 대신 `inotifywait`
| 방식 | 장점 | 단점 |
|---|---|---|
| cron (1분 주기) | 구현이 단순함 | 최대 1분 지연, 변경이 없어도 계속 실행됨 |
| **inotifywait** ✅ | 커널 이벤트 기반이라 **즉시 반응**, 대기 중 자원 소모가 거의 없음 | 스크립트 설계가 필요함 |

### ② 인증: 개인 SSH 키 대신 **Deploy Key**
| 방식 | 접근 범위 |
|---|---|
| 개인 SSH 키 | ❌ 내 계정의 **모든 저장소** |
| 개인 Access Token | ❌ 권한 설정에 따라 넓어질 수 있음 |
| **Deploy Key** ✅ | **저장소 1개**에 한정 |

키는 서버에서 **새로 생성**해서, 개인 키가 서버로 옮겨가지 않게 했습니다.

### ③ 실행 계정: `root` 대신 **전용 사용자 `deploy`**
push 권한이 있는 키와 스크립트를 sudo 권한이 없는 전용 계정에 두었습니다. 스크립트가 악용되더라도 서버 전체로 피해가 번지지 않게 하기 위해서입니다.

### ④ 프로세스 관리: **systemd**
`nohup`이나 `screen`은 재부팅하면 사라집니다. systemd로 등록해서 **부팅 시 자동 시작**과 **비정상 종료 시 자동 재시작**(`Restart=always`)을 보장했습니다.

---

## 🛠 5. 구현

### 핵심 스크립트 `auto-push.sh`
```bash
#!/usr/bin/env bash
REPO_DIR="$HOME/site"
BRANCH="main"
QUIET=3
EVENTS="close_write,create,delete,moved_to,moved_from"
EXCLUDE='(^|/)\.git(/|$)'

cd "$REPO_DIR" || exit 1

# 커밋 안 된 변경이나 push 안 된 커밋이 남아 있는지
has_work() {
  [ -n "$(git status --porcelain)" ] || \
  [ "$(git rev-list --count "origin/$BRANCH..HEAD")" -gt 0 ]
}

while true; do
  if ! has_work; then
    inotifywait -qq -r -e "$EVENTS" --exclude "$EXCLUDE" "$REPO_DIR" || { sleep 5; continue; }
  fi
  # Debounce: 3초간 추가 변경이 없을 때까지 대기
  while inotifywait -qq -r -t "$QUIET" -e "$EVENTS" --exclude "$EXCLUDE" "$REPO_DIR"; do :; done

  git add -A
  git diff --cached --quiet || git commit -q -m "auto: $(date '+%F %T')"

  if git pull -q --rebase --autostash origin "$BRANCH" && git push -q origin "$BRANCH"; then
    echo "push 완료: $(git log -1 --format='%h %s')"
  else
    git rebase --abort 2>/dev/null
    echo "push 실패 - 30초 후 재시도" >&2
    sleep 30
  fi
done
```

### 설계 포인트
| 고민한 문제 | 해결 방법 |
|---|---|
| 저장할 때마다 커밋이 쏟아짐 | **Debounce:** 마지막 변경 후 3초간 조용할 때만 커밋 |
| push 도중 생긴 변경이 누락됨 | `has_work()`로 남은 작업이 있는지 먼저 확인하고 바로 이어서 처리 |
| 네트워크 오류로 push 실패 | 실패하면 rebase를 정리하고 30초 뒤 재시도 |
| GitHub 웹에서 직접 수정해 충돌 | push 전에 `pull --rebase --autostash`로 먼저 동기화 |
| vim 등이 파일을 바꿔치기하며 저장 | `moved_to`, `moved_from` 이벤트까지 감지 |
| `.git` 내부 변경이 다시 이벤트를 일으킴 | `--exclude`로 `.git` 디렉터리 제외 |

### systemd 서비스
```ini
[Unit]
Description=Auto push ~/site to GitHub Pages
After=network-online.target
Wants=network-online.target

[Service]
User=deploy
ExecStart=/home/deploy/auto-push.sh
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
```

---

## 🐛 6. 트러블슈팅

### Issue #1. `deploy is not in the sudoers file`
**상황:** `deploy` 계정에서 패키지를 설치하다가 권한 오류가 발생했습니다.
```
deploy@server:~$ sudo apt install -y git inotify-tools
deploy is not in the sudoers file.
```
**원인:** `deploy`는 최소 권한 원칙에 따라 **일부러 sudo 권한 없이** 만든 계정이었습니다.

**해결:** `deploy`에 sudo 권한을 주는 대신, **작업 단위로 계정을 나눴습니다.**
- 시스템 작업(패키지 설치, systemd 등록) → `root`
- 애플리케이션 작업(키 생성, 저장소, 스크립트) → `deploy`

> 💡 오류를 없애려고 권한을 넓히기보다, **설계 의도를 지키는 쪽**을 선택했습니다.

---

### Issue #2. `claude: command not found` (사용자별 설치 경로)
**상황:** root로 설치한 CLI 도구가 `deploy` 계정에서는 실행되지 않았습니다.

**원인:** 해당 도구는 **설치한 사용자의 홈 디렉터리**(`~/.local/bin`)에 설치되는 방식이었습니다. 그래서 root가 설치한 파일은 `/root/.local/bin`에 있었고, `deploy`는 이 경로에 접근할 수 없었습니다.

**해결:** 실제로 사용할 `deploy` 계정으로 다시 설치하고 PATH를 등록했습니다. 강력한 도구일수록 root가 아닌 **권한이 제한된 계정**에서 실행하는 게 맞다고 판단했습니다.

---

### Issue #3. "root가 deploy의 폴더를 못 본다?"
**상황:** root에서 `ls ~`를 하니 `deploy`가 만든 파일이 보이지 않았습니다.

**원인:** 권한 문제가 아니라 **`~`(홈 디렉터리)가 사용자마다 다르기 때문**이었습니다.

| 사용자 | `~`가 가리키는 곳 |
|---|---|
| root | `/root` |
| deploy | `/home/deploy` |

**해결:** 다른 계정의 파일은 `/home/deploy/site`처럼 **절대 경로**로 접근했습니다.

---

### Issue #4. 스크립트는 있는데 자동 배포가 안 됨
**상황:** 스크립트를 만들고 파일을 수정했지만 아무 일도 일어나지 않았습니다.

**원인:** 스크립트 파일을 **만든 것**과 **실행 중인 것**은 다른 상태입니다. 실행해 줄 프로세스가 없었습니다.

**해결:** systemd 서비스로 등록해서 상시 실행되게 하고, `systemctl status`로 `active (running)` 상태를 확인했습니다.

---

### Issue #5. 자동화가 공개하면 안 될 파일까지 올릴 위험
**상황:** `git add -A`는 폴더 안의 **모든 파일**을 공개 저장소로 올립니다. 편집기 임시 파일이나 도구 설정 파일도 예외가 아닙니다.

**해결:** `.gitignore`로 올라가면 안 되는 파일을 미리 막았습니다.
```gitignore
# 편집기 임시 파일
*.swp
*~
.DS_Store
# 비밀 정보, 로그
.env
*.key
*.pem
*.log
# 개발 도구 설정
.claude/
CLAUDE.md
```

> 💡 자동화는 실수도 **자동으로, 즉시** 배포합니다. 그래서 무엇을 올리지 *않을지*부터 정의했습니다.

---

## 🔐 7. 보안 고려사항

| 위협 | 대응 |
|---|---|
| 서버 SSH 무차별 대입 공격 | 네이버 클라우드 **ACG**에서 22번 포트를 **내 IP만 허용** |
| 서버 침해 시 GitHub 계정 전체 노출 | 저장소 1개로 범위가 제한된 **Deploy Key** 사용 |
| 키 파일 유출 | 서버에서 직접 생성하고 `chmod 600` / `~/.ssh`는 `700` |
| 스크립트 악용 시 서버 장악 | sudo 권한 없는 전용 계정 `deploy`로 실행 |
| 불필요한 공격 면 | 사이트는 GitHub가 서비스하므로 서버의 **80/443 포트는 닫음** |
| 비밀 정보 공개 | `.gitignore`로 키, 환경 변수, 로그 제외 |

**서버 폐기 시 체크리스트**
- [ ] GitHub **Deploy Key 삭제** (서버가 없어져도 키는 살아 있음)
- [ ] 서버에 로그인된 외부 서비스 세션 정리
- [ ] 서버를 "정지"가 아닌 **"반납"**
- [ ] 스냅샷, 추가 스토리지, 공인 IP 잔존 여부 확인

---

## ✅ 8. 결과

**Before**
```
파일 수정 → 서버 접속 → git add → git commit → git push → 배포 확인
```

**After**
```
파일 저장 → (끝) ✨
```

- 파일을 저장하면 **약 3초 뒤 자동 push**, 이어서 GitHub Actions가 배포
- 하위 폴더를 포함한 **추가 · 수정 · 삭제 · 이름 변경** 모두 반영
- 재부팅이나 프로세스 종료 후에도 systemd가 **자동 복구**
- **CI 서버 운영 비용 0원**

---

## 💡 9. 배운 점

1. **최소 권한 원칙은 불편함을 감수할 가치가 있다**
   `sudoers` 오류를 권한 추가로 덮지 않고, 계정별로 역할을 나누는 방식으로 풀었습니다.

2. **자동화는 정상 경로보다 예외 경로 설계가 더 어렵다**
   연속 저장, push 중 변경, 네트워크 실패, 원격 충돌처럼 "평소엔 안 일어나는 일"을 다루는 데 대부분의 시간을 썼습니다.

3. **Linux 사용자 모델에 대한 이해**
   `~`의 의미, 사용자별 설치 경로, 홈 디렉터리 권한을 실제 문제를 겪으며 체감했습니다.

4. **인프라는 줄이고 책임은 나누기**
   예전에는 Jenkins 서버가 하던 일을, 이제는 **"변경 감지는 서버, 배포는 GitHub Actions"**로 나눠 처리할 수 있었습니다.

---

## 📂 프로젝트 구조
```
/home/deploy/
├── auto-push.sh                    # 변경 감지 & 자동 push 스크립트
└── site/                           # GitHub Pages 저장소 (감시 대상)
    ├── .github/workflows/static.yml
    ├── .gitignore
    ├── index.html
    └── ...

/etc/systemd/system/
└── auto-push.service               # 상시 실행 서비스
```

---

<p align="center">
  <sub>Built with 🐧 Ubuntu · ☁️ Naver Cloud · ⚙️ GitHub Actions</sub>
</p>

