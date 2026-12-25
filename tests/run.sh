#!/bin/bash
# bash tests/run.sh real|xiaomi|ideapad OUTDIR : run the indicator in an isolated, invisible
# GNOME Shell, on this laptop's sensors or on a simulated laptop (25 seconds).
set -e
MODE=$1 T=$2 ID=laptop-power@savelov
cd "$(dirname "$(readlink -f "$0")")/.."
mkdir "$T"; mkdir -m 700 "$T/run"; X=$T/home/.local/share/gnome-shell/extensions; mkdir -p "$X/harness@test"
cp -r $ID "$X/"; cp tests/harness.js "$X/harness@test/extension.js"
V=$(gnome-shell --version | sed 's/[^0-9]*\([0-9]*\).*/\1/')
echo "{\"uuid\":\"harness@test\",\"name\":\"t\",\"description\":\"t\",\"shell-version\":[\"$V\"]}" > "$X/harness@test/metadata.json"
if [ "$MODE" != real ]; then
    export LAPTOP_POWER_SYSFS=$T/sys; C=$T/sys/class
    put() { mkdir -p "$(dirname "$C/$1")"; echo "$2" > "$C/$1"; }
    put power_supply/ADP0/type Mains; put power_supply/ADP0/online 1
    put power_supply/BAT0/type Battery; put power_supply/BAT0/status Charging; put power_supply/BAT0/capacity 80; put power_supply/BAT0/power_now 12400000
    put power_supply/AAmouse/type Battery; put power_supply/AAmouse/scope Device; put power_supply/AAmouse/capacity 5
    put hwmon/hwmon0/name coretemp; put hwmon/hwmon0/temp1_input 50000
    H=hwmon/hwmon3
    if [ "$MODE" = ideapad ]; then
    export UNPLUGGED_POWER1=8400000
    put $H/name s540_fan; put $H/fan1_label "Fan 1"; put $H/fan1_input 3100; put $H/fan2_label "Fan 2"; put $H/fan2_input 2800
    put $H/power1_label "System total"; put $H/power1_input 9700000; put $H/power2_label "From charger"; put $H/power2_input 15000000
    put $H/power3_label "Into battery"; put $H/power3_input 5300000; put $H/temp1_label "Inside 1"; put $H/temp1_input 36000
    else
    export UNPLUGGED_POWER1=0
    put $H/name tm1701_fan; put $H/throttle_level 0
    put $H/fan1_label "Fan A"; put $H/fan1_input 3752; put $H/fan2_label "Fan B"; put $H/fan2_input 3766
    put $H/curr1_label "AC input"; put $H/curr1_input 2200
    put $H/power1_label "AC input (at 20 V)"; put $H/power1_input 44000000; put $H/power2_label "CPU boost limit"; put $H/power2_input 44000000
    put $H/temp1_label "Inside 1"; put $H/temp1_input 41000; put $H/temp2_label "Inside 2"; put $H/temp2_input 38000
    fi
fi
export HOME=$T/home XDG_CONFIG_HOME=$T/home/.config XDG_DATA_HOME=$T/home/.local/share XDG_CACHE_HOME=$T/home/.cache XDG_RUNTIME_DIR=$T/run SHOT=$T/shot.png GSETTINGS_BACKEND=keyfile
unset DISPLAY WAYLAND_DISPLAY
timeout 40 dbus-run-session -- sh -c "gsettings set org.gnome.shell enabled-extensions '[\"$ID\",\"harness@test\"]'; gsettings set org.gnome.shell welcome-dialog-last-shown-version 99; timeout 24 gnome-shell --headless --virtual-monitor 1280x720" > "$T/log" 2>&1 || true
grep -aoE ' T [a-z].*|JS ERROR.*|laptop-power@savelov: .*' "$T/log"
