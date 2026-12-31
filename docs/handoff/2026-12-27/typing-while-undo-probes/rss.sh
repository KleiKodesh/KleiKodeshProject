while true; do m=$(ps -eo rss,args | grep "type=renderer" | grep -v grep | sort -rn | head -1 | awk '{print int($1/1024)}'); echo "$(date +%T) ${m:-0}"; sleep 5; done
