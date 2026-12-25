#!/bin/bash
# Lists what this laptop reports about fans, power and temperatures: at idle, after
# 25 seconds of full CPU load, and 10 seconds later. Read-only, needs no root.
# Usage: bash sensor-report.sh          (once on the charger, once on battery)
# The report has no serial numbers, host name or user name.
rd() { cat "$1" 2>/dev/null; }
hide() { awk -v a="$1" -v b="$2" '{ o = ""; while (a != "" && (i = index($0, a))) { o = o substr($0, 1, i - 1) b; $0 = substr($0, i + length(a)) } print o $0 }'; }

machine() {
    for f in sys_vendor product_name product_version product_family bios_version; do echo "$f: $(rd /sys/class/dmi/id/$f)"; done
    echo "cpu: $(sed -n 's/^model name.*: //p' /proc/cpuinfo | head -1)"
    echo "kernel: $(uname -r)"
    echo "system: $(. /etc/os-release; echo "$PRETTY_NAME"), desktop: $XDG_CURRENT_DESKTOP $XDG_SESSION_TYPE"
    command -v plasmashell >/dev/null && plasmashell --version 2>/dev/null
    echo "secure boot / lockdown: $(rd /sys/kernel/security/lockdown)"
    echo; echo "== modules"; lsmod | awk '{print $1}' | grep -iE 'lenovo|ideapad|yoga|wmi|k10temp|amdgpu|coretemp|_fan' | sort | tr '\n' ' '
    echo; for m in yogafan lenovo-wmi-other; do modinfo -n $m >/dev/null 2>&1 && echo "$m: available" || echo "$m: not in this kernel"; done
    echo; echo "== WMI interfaces"; ls /sys/bus/wmi/devices 2>/dev/null | tr '\n' ' '
    echo; echo; echo "== kernel messages"; journalctl -k -b -o cat --no-pager 2>/dev/null | grep -E '^(lenovo[-_]wmi|yogafan|ideapad_acpi|ideapad_laptop)' | tail -20
}

readings() {
    echo; echo "== $1"
    for h in /sys/class/hwmon/hwmon*; do
        n=$(rd "$h/name"); l=
        for f in "$h"/{fan,power,temp,curr,in}*_{input,average}; do
            [ -e "$f" ] || continue
            b=${f##*/}; l="$l $b[$(rd "${f%_*}_label")]=$(rd "$f" || echo none)"
        done
        echo "$n:$l"
    done
    for s in /sys/class/power_supply/*; do
        [ "$(rd "$s/scope")" = Device ] && continue    # mouse, headphones
        l=; for f in type status online capacity power_now current_now voltage_now energy_full energy_full_design charge_full; do
            [ -e "$s/$f" ] && l="$l $f=$(rd "$s/$f" || echo none)"; done
        echo "supply ${s##*/}:$l"
    done
}

ac=battery; for s in /sys/class/power_supply/*; do [ "$(rd "$s/type")" = Mains ] && [ "$(rd "$s/online")" = 1 ] && ac=charger; done
out=sensor-report-$ac.txt
echo "Measuring on $ac for about 40 seconds; the fans may get louder."
{
    machine
    readings idle
    for ((i = 0; i < $(nproc); i++)); do timeout 25 sh -c 'while :; do :; done' & done
    sleep 23; readings "full load"
    wait; sleep 10; readings "after load"
} 2>/dev/null | sed -E 's/([0-9a-fA-F]{2}[:_-]){5}[0-9a-fA-F]{2}/<address>/g' | hide "$(uname -n)" "<computer>" | hide "$(id -un)" "<user>" > "$out"
echo "Saved as $PWD/$out"
