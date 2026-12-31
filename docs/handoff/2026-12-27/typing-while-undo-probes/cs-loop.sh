S=/tmp/claude-0/s/349877130660/scratchpad
for i in 1 2 3 4 5 6 7 8; do for w in ours master; do
 [ $w = ours ] && cd /home/user/KleiKodeshProject/KitveiHakodesh/vue-frontend || cd $S/hl/KitveiHakodesh/vue-frontend
 timeout 200 node e2e-hosted/run-linux-rig.mjs cell-selection --built --only 'open|a window of its own' > $S/cs-$w-$i.log 2>&1
 echo "$w $i $(grep -a '^\[rig.*\(FAIL\|PASS\).*own' $S/cs-$w-$i.log | cut -c1-330)"
done; done
