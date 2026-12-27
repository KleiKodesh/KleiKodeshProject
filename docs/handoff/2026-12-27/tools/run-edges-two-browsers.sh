cd /home/user/work/rev-golden/paged-view
export FASTDOCVIEW_DEV_URL=http://127.0.0.1:5391 PAGED_VIEW_DEMO_PORT=5392 REV_DUMP=1
for v in 147.0.7727.15 131.0.6778.204; do for d in float floatB; do PAGED_VIEW_BROWSER=/tmp/claude-0/s/644687074087/scratchpad/br/$v/chrome-headless-shell-linux64/chrome-headless-shell REV_DIR=/tmp/claude-0/s/644687074087/scratchpad/$d node playwright/revEdges.mjs > /tmp/claude-0/s/644687074087/scratchpad/af-$d-${v%%.*}.txt 2>&1; done; done
