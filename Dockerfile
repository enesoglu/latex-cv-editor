ARG NODE_IMAGE=node:22-alpine
ARG GO_IMAGE=golang:1.26.11-alpine3.23
ARG DISTROLESS_IMAGE=gcr.io/distroless/static-debian12:nonroot
ARG WORKER_BASE_IMAGE=debian:trixie-slim

# ---------------------------------------------------------------------------
# Stage 1: Build Vite + TypeScript frontend
# ---------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS web-builder
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web/ ./
RUN npm run build

# ---------------------------------------------------------------------------
# Stage 2: Build static Go binaries (api & worker)
# ---------------------------------------------------------------------------
FROM ${GO_IMAGE} AS go-builder
WORKDIR /src
COPY go.mod ./
COPY cmd/ ./cmd/
COPY internal/ ./internal/
COPY templates/ ./templates/
COPY web/embed.go ./web/embed.go
COPY --from=web-builder /src/web/dist ./web/dist

ARG VERSION=""
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w -X github.com/enesoglu/latex-cv-editor/internal/api.Version=${VERSION}" -o /out/api ./cmd/api \
 && CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o /out/worker ./cmd/worker

# ---------------------------------------------------------------------------
# Target: api (distroless, non-root, no TeX Live)
# ---------------------------------------------------------------------------
FROM ${DISTROLESS_IMAGE} AS api
LABEL org.opencontainers.image.source="https://github.com/enesoglu/latex-cv-editor" \
      org.opencontainers.image.description="LaTeX CV Editor API gateway and embedded web UI" \
      org.opencontainers.image.licenses="MIT"
COPY --from=go-builder /out/api /api
EXPOSE 8080
USER nonroot:nonroot
ENTRYPOINT ["/api"]

# ---------------------------------------------------------------------------
# Target: worker (minimal pinned TeX Live 2025 + hardened texmf.cnf)
# ---------------------------------------------------------------------------
FROM ${WORKER_BASE_IMAGE} AS worker
LABEL org.opencontainers.image.source="https://github.com/enesoglu/latex-cv-editor" \
      org.opencontainers.image.description="LaTeX CV Editor isolated TeX Live 2025 compilation worker" \
      org.opencontainers.image.licenses="MIT"

ARG TL_YEAR=2025
ARG TL_REPO=https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2025/tlnet-final
ARG TL_FALLBACK_REPO=https://texlive.info/historic/systems/texlive/2025/tlnet-final

ENV DEBIAN_FRONTEND=noninteractive
ENV PATH="/usr/local/texlive/${TL_YEAR}/bin/x86_64-linux:/usr/local/texlive/${TL_YEAR}/bin/aarch64-linux:${PATH}"

RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates \
      coreutils \
      fontconfig \
      perl \
      util-linux \
      wget \
      xz-utils \
    && rm -rf /var/lib/apt/lists/*

# Install pinned TeX Live plus the CV packages, and Noto Sans with it: tlmgr
# cannot download without wget and xz-utils (both are purged at the end of
# this step), so the ~91 MB noto package is installed, stripped to its four
# Regular/Bold/Italic/BoldItalic Noto Sans faces plus the OFL licence in
# texmf-local, and removed again, all before the layer is committed.
RUN set -eux; \
    mkdir -p /tmp/install-tl; \
    cd /tmp/install-tl; \
    if ! wget -q --tries=3 --timeout=30 "${TL_REPO}/install-tl-unx.tar.gz"; then \
      echo "Primary TL mirror failed, falling back to ${TL_FALLBACK_REPO}"; \
      TL_ACTIVE_REPO="${TL_FALLBACK_REPO}"; \
      wget -q --tries=3 --timeout=30 "${TL_ACTIVE_REPO}/install-tl-unx.tar.gz"; \
    else \
      TL_ACTIVE_REPO="${TL_REPO}"; \
    fi; \
    tar -xzf install-tl-unx.tar.gz --strip-components=1; \
    printf '%s\n' \
      "selected_scheme scheme-basic" \
      "TEXDIR /usr/local/texlive/${TL_YEAR}" \
      "TEXMFLOCAL /usr/local/texlive/texmf-local" \
      "TEXMFSYSCONFIG /usr/local/texlive/${TL_YEAR}/texmf-config" \
      "TEXMFSYSVAR /usr/local/texlive/${TL_YEAR}/texmf-var" \
      "TEXMFHOME ~/.texmf" \
      "option_doc 0" \
      "option_src 0" \
      "option_sys_bin 0" \
      "option_sys_info 0" \
      "option_sys_man 0" \
      > texlive.profile; \
    ./install-tl --no-interaction --profile=texlive.profile --repository="${TL_ACTIVE_REPO}"; \
    ARCH_BIN="$(dirname "$(command -v tlmgr)")"; \
    ln -sf "${ARCH_BIN}" /usr/local/texlive/bin-active; \
    "${ARCH_BIN}/tlmgr" option repository "${TL_ACTIVE_REPO}"; \
    "${ARCH_BIN}/tlmgr" install \
      xetex \
      collection-latexrecommended \
      collection-fontsrecommended \
      moderncv \
      academicons \
      accsupp \
      adjustbox \
      arydshln \
      biblatex \
      bidi \
      changepage \
      collectbox \
      colortbl \
      contour \
      csquotes \
      dashrule \
      datetime2 \
      enumitem \
      environ \
      etoolbox \
      europasscv \
      fancyhdr \
      figureversions \
      fontawesome \
      fontawesome5 \
      fontawesome6 \
      fontaxes \
      fontspec \
      geometry \
      hyperref \
      hyphenat \
      ifmtarg \
      ifoddpage \
      iftex \
      lastpage \
      lato \
      lm \
      logreq \
      ly1 \
      makecell \
      microtype \
      multirow \
      mweights \
      needspace \
      paracol \
      parskip \
      pdfx \
      polyglossia \
      preprint \
      ragged2e \
      sectsty \
      simpleicons \
      soul \
      sourcesanspro \
      substr \
      supertabular \
      tabularray \
      tcolorbox \
      textpos \
      titlesec \
      tools \
      tracklang \
      trimspaces \
      ulem \
      varwidth \
      wrapfig \
      xcolor \
      xifthen \
      xmpincl \
      xstring \
      zref \
      babel-turkish \
      hyphen-turkish; \
    noto_src="/usr/local/texlive/${TL_YEAR}/texmf-dist/fonts/truetype/google/noto"; \
    noto_dst="/usr/local/texlive/texmf-local/fonts/truetype/noto"; \
    "${ARCH_BIN}/tlmgr" install --with-doc noto; \
    mkdir -p "${noto_dst}"; \
    cp "${noto_src}/NotoSans-Regular.ttf" \
       "${noto_src}/NotoSans-Bold.ttf" \
       "${noto_src}/NotoSans-Italic.ttf" \
       "${noto_src}/NotoSans-BoldItalic.ttf" \
       "${noto_dst}/"; \
    noto_ofl="$(find "/usr/local/texlive/${TL_YEAR}/texmf-dist/doc/fonts/noto" -maxdepth 1 -type f -iname 'LICENSE_OFL*')"; \
    [ -n "${noto_ofl}" ]; \
    cp ${noto_ofl} "${noto_dst}/"; \
    "${ARCH_BIN}/tlmgr" remove noto; \
    "${ARCH_BIN}/fmtutil-sys" --byfmt pdflatex; \
    "${ARCH_BIN}/fmtutil-sys" --byfmt xelatex; \
    if [ -f "/usr/local/texlive/${TL_YEAR}/texmf-var/fonts/conf/texlive-fontconfig.conf" ]; then \
      ln -sf "/usr/local/texlive/${TL_YEAR}/texmf-var/fonts/conf/texlive-fontconfig.conf" /etc/fonts/conf.d/09-texlive.conf; \
    else \
      printf '%s\n' \
        '<?xml version="1.0"?>' \
        '<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">' \
        '<fontconfig>' \
        "  <dir>/usr/local/texlive/${TL_YEAR}/texmf-dist/fonts/opentype</dir>" \
        "  <dir>/usr/local/texlive/${TL_YEAR}/texmf-dist/fonts/truetype</dir>" \
        '</fontconfig>' \
        > /etc/fonts/conf.d/09-texlive.conf; \
    fi; \
    printf '%s\n' \
      '<?xml version="1.0"?>' \
      '<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">' \
      '<fontconfig>' \
      '  <dir>/usr/local/texlive/texmf-local/fonts/truetype</dir>' \
      '</fontconfig>' \
      > /etc/fonts/conf.d/10-texmf-local.conf; \
    fc-cache -f; \
    for face in Regular Bold Italic BoldItalic; do \
      fc-list | grep "/NotoSans-${face}.ttf:" > /dev/null; \
    done; \
    rm -rf /tmp/install-tl \
           "/usr/local/texlive/${TL_YEAR}/tlpkg/backups"/* \
           "/usr/local/texlive/${TL_YEAR}/texmf-dist/doc" \
           "/usr/local/texlive/${TL_YEAR}/texmf-dist/source"; \
    apt-get purge -y --auto-remove wget xz-utils; \
    rm -rf /var/lib/apt/lists/*

# Harden TeX Live engine configuration inside rootfs (read-only at runtime)
RUN printf '\n%% latex-cv-editor sandbox hardening\nopenin_any = p\nopenout_any = p\nshell_escape = f\nshell_escape_commands = none\nmax_print_line = 1000\n' \
    >> "/usr/local/texlive/${TL_YEAR}/texmf.cnf"

ENV PATH="/usr/local/texlive/bin-active:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

RUN groupadd -g 10001 texworker \
 && useradd -u 10001 -g 10001 -M -s /usr/sbin/nologin texworker \
 && mkdir -p /work \
 && chown 10001:10001 /work

COPY --from=go-builder /out/worker /worker

EXPOSE 8081
USER 10001:10001
ENTRYPOINT ["/worker"]
