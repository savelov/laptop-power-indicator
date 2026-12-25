#!/usr/bin/env python3
"""python3 tests/run.py OUTDIR: test the indicator in isolated, invisible GNOME Shells
(five at once, about 30 seconds) on this laptop's sensors and on simulated laptops.
OUTDIR must not exist; it gets the logs and a screenshot of each menu."""
import json, os, re, subprocess, sys
from pathlib import Path

ID = 'laptop-power@savelov'
ROOT = Path(__file__).resolve().parent.parent
OUT = Path(sys.argv[1]).resolve()


def bat(status, **kw): return {'type': 'Battery', 'status': status, **kw}
def ac(online=1, type='Mains'): return {'type': type, 'online': online}


K10 = {'name': 'k10temp', 'temp1_label': 'Tctl', 'temp1_input': 52000}
INTEL = {'name': 'coretemp', 'temp1_label': 'Package id 0', 'temp1_input': 61000, 'temp2_label': 'Core 0', 'temp2_input': 59000}
APU = {'name': 'amdgpu', 'in0_label': 'vddgfx', 'in1_label': 'vddnb', 'power1_label': 'PPT', 'power1_average': 18200000,
       'temp1_label': 'edge', 'temp1_input': 48000}
YOGAFAN = {'name': 'yogafan', 'fan1_input': 3140, 'fan2_input': 2890}    # no labels, as in the kernel
UNPLUG = 'echo 0 > power_supply/{ac}/online; echo Discharging > power_supply/{bat}/status\n'

# name: (hwmon drivers, power supplies, {step: shell script run in class/}, {step: expected line})
LAPTOPS = {
    # Lenovo with yogafan (Linux 7.1+); the driver is unloaded and comes back as another hwmonN.
    'yogafan': ([{'name': 'nvme', 'temp1_input': 40000}, K10, APU, YOGAFAN],
                {'ACAD': ac(), 'BAT0': bat('Charging', power_now=45300000)},
                {'on battery': UNPLUG.format(ac='ACAD', bat='BAT0') + 'echo 9100000 > power_supply/BAT0/power_now\necho 0 > hwmon/hwmon3/fan2_input',
                 'driver gone': 'mv hwmon/hwmon3 ../parked', 'driver back': 'mv ../parked hwmon/hwmon9'},
                {'plugged in': 'CPU 18 W · 3100 RPM | CPU and graphics=18 W; Battery=Charging, +45.3 W; Fan 1=3140 RPM; Fan 2=2890 RPM; CPU=52 °C',
                 'on battery': '9 W · 3100 RPM | Total=9 W, battery; CPU and graphics=18 W; Battery=Discharging, −9.1 W; Fan 1=3140 RPM; Fan 2=0 RPM; CPU=52 °C',
                 'driver gone': '9 W | Total=9 W, battery; CPU and graphics=18 W; Battery=Discharging, −9.1 W; CPU=52 °C; Fans=not reported',
                 'driver back': '9 W · 3100 RPM | Total=9 W, battery; CPU and graphics=18 W; Battery=Discharging, −9.1 W; Fan 1=3140 RPM; Fan 2=0 RPM; CPU=52 °C'}),
    # Both Lenovo drivers at once: the fans must not appear twice.
    'lenovo-wmi': ([YOGAFAN, {'name': 'lenovo_wmi_other', 'fan1_input': 3100, 'fan1_target': 0, 'fan1_div': 100, 'fan2_input': 2800}, K10, APU],
                   {'ACAD': ac(), 'BAT0': bat('Full', power_now=2900000)}, {},
                   {'plugged in': 'CPU 18 W · 3100 RPM | CPU and graphics=18 W; Battery=Full; Fan 1=3100 RPM; Fan 2=2800 RPM; CPU=52 °C'}),
    # yogafan loaded, but every read fails: say so instead of showing dashes.
    'yogafan-broken': ([K10, APU, {'name': 'yogafan', 'fan1_input': None}],
                       {'ACAD': ac(), 'BAT0': bat('Not charging', power_now=0)}, {},
                       {'plugged in': 'CPU 18 W | CPU and graphics=18 W; Battery=Not charging; CPU=52 °C; Fans=not reported'}),
    # Intel ThinkPad: two batteries, second fan absent (65535), no processor power.
    'thinkpad': ([INTEL, {'name': 'thinkpad', 'fan1_input': 2650, 'fan2_input': 65535, 'temp1_input': 50000}],
                 {'AC': ac(), 'BAT0': bat('Not charging', power_now=0), 'BAT1': bat('Charging', power_now=21000000)},
                 {'on battery': UNPLUG.format(ac='AC', bat='BAT1') + 'echo 7400000 > power_supply/BAT1/power_now'},
                 {'plugged in': '2700 RPM | Battery=Charging, +21.0 W; Fan 1=2650 RPM; CPU=61 °C',
                  'on battery': '7 W · 2700 RPM | Total=7 W, battery; Battery=Discharging, −7.4 W; Fan 1=2650 RPM; CPU=61 °C'}),
    # Dell: current and voltage only, two Dell drivers, a separate AMD card, a mouse.
    'dell': ([INTEL, {'name': 'dell_ddv', 'fan1_label': 'CPU Fan', 'fan1_input': 2510},
              {'name': 'dell_smm', 'fan1_label': 'Processor Fan', 'fan1_input': 2500, 'fan2_label': 'Processor Fan', 'fan2_input': 2300},
              {'name': 'amdgpu', 'in0_label': 'vddgfx', 'power1_label': 'PPT', 'power1_average': 60000000, 'fan1_input': 1900}],
             {'AC': ac(), 'BAT0': bat('Full', current_now=0, voltage_now=12600000), 'hidpp_battery_0': bat('Discharging', scope='Device', power_now=1000)},
             {'on battery': UNPLUG.format(ac='AC', bat='BAT0') + 'echo -1000000 > power_supply/BAT0/current_now'},
             {'plugged in': '2500 RPM | Battery=Full; Processor Fan=2500 RPM; Processor Fan (2)=2300 RPM; CPU=61 °C',
              'on battery': '13 W · 2500 RPM | Total=13 W, battery; Battery=Discharging, −12.6 W; Processor Fan=2500 RPM; Processor Fan (2)=2300 RPM; CPU=61 °C'}),
    # Asus X505BA as recorded: AMD graphics without a power reading, and fam15h_power, which is wrong.
    'asus': ([{'name': 'acpitz', 'temp1_input': 35000}, {'name': 'amdgpu', 'in0_label': 'vddgfx', 'in1_label': 'vddnb', 'temp1_input': 26000},
              {'name': 'k10temp', 'temp1_input': 29000}, {'name': 'fam15h_power', 'power1_input': 17919, 'power1_average': 2099},
              {'name': 'asus', 'fan1_label': 'cpu_fan', 'fan1_input': 3200, 'fan2_label': 'gpu_fan', 'fan2_input': 2500, 'fan3_label': 'mid_fan', 'fan3_input': 2100}],
             {'AC0': ac(), 'BAT0': bat('Charging', power_now=4856941)},
             {'on battery': UNPLUG.format(ac='AC0', bat='BAT0') + 'echo 4800000 > power_supply/BAT0/power_now'},
             {'plugged in': '3200 RPM | Battery=Charging, +4.9 W; CPU fan=3200 RPM; GPU fan=2500 RPM; Mid fan=2100 RPM; CPU=29 °C',
              'on battery': '5 W · 3200 RPM | Total=5 W, battery; Battery=Discharging, −4.8 W; CPU fan=3200 RPM; GPU fan=2500 RPM; Mid fan=2100 RPM; CPU=29 °C'}),
    # USB-C ports instead of a charger entry, only the ACPI standard fan, which stands still.
    'usb-c': ([{'name': 'acpi_fan', 'fan1_input': 0}, INTEL],
              {'BAT0': bat('Charging', power_now=30000000), 'ucsi-1': ac(0, 'USB'), 'ucsi-2': ac(1, 'USB')},
              {'on battery': UNPLUG.format(ac='ucsi-2', bat='BAT0') + 'echo 5000000 > power_supply/BAT0/power_now'},
              {'plugged in': '0 RPM | Battery=Charging, +30.0 W; Fan 1=0 RPM; CPU=61 °C',
               'on battery': '5 W · 0 RPM | Total=5 W, battery; Battery=Discharging, −5.0 W; Fan 1=0 RPM; CPU=61 °C'}),
    # No fan, no battery.
    'bare': ([INTEL], {}, {}, {'plugged in': '61 °C | CPU=61 °C; Fans=not reported'}),
    # The two laptops with their own driver.
    's540': ([K10, APU, YOGAFAN,
              {'name': 's540_fan', 'fan1_label': 'Fan 1', 'fan1_input': 3100, 'fan2_label': 'Fan 2', 'fan2_input': 2800,
               'power1_label': 'System total', 'power1_input': 9700000, 'power2_label': 'From charger', 'power2_input': 15000000,
               'power3_label': 'Into battery', 'power3_input': 5300000, 'temp1_label': 'Inside 1', 'temp1_input': 36000}],
             {'ACAD': ac(), 'BAT1': bat('Charging', power_now=12400000)},
             {'on battery': UNPLUG.format(ac='ACAD', bat='BAT1') + 'cd hwmon/hwmon3; echo 8400000 > power1_input; echo 0 > power2_input; echo 0 > power3_input'},
             {'plugged in': '10 W · 3100 RPM | Total=10 W, charger; From charger=15 W; Battery=Charging, +5.3 W; Fan 1=3100 RPM; Fan 2=2800 RPM; Inside 1=36 °C',
              'on battery': '8 W · 3100 RPM | Total=8 W, battery; From charger=0 W; Battery=Discharging, −8.4 W; Fan 1=3100 RPM; Fan 2=2800 RPM; Inside 1=36 °C'}),
    'tm1701': ([INTEL, {'name': 'tm1701_fan', 'fan1_label': 'Fan A', 'fan1_input': 3752, 'fan2_label': 'Fan B', 'fan2_input': 3766,
                        'power1_label': 'AC input (at 20 V)', 'power1_input': 44000000, 'power2_label': 'CPU boost limit', 'power2_input': 44000000,
                        'temp1_label': 'Inside 1', 'temp1_input': 41000, 'throttle_level': 0}],
               {'ADP0': ac(), 'BAT0': bat('Charging', power_now=12400000)},
               {'on battery': UNPLUG.format(ac='ADP0', bat='BAT0') + 'echo 0 > hwmon/hwmon1/power1_input; echo 5 > hwmon/hwmon1/throttle_level'},
               {'plugged in': '44 W · 3800 RPM | Total=44 W, charger; AC input (at 20 V)=44 W; CPU boost limit=44 W; Battery=Charging, +12.4 W; Fan A=3752 RPM; Fan B=3766 RPM; Inside 1=41 °C; Throttle level=0 (no limit)',
                'on battery': '12 W · 3800 RPM | Total=12 W, battery; AC input (at 20 V)=0 W; CPU boost limit=44 W; Battery=Discharging, −12.4 W; Fan A=3752 RPM; Fan B=3766 RPM; Inside 1=41 °C; Throttle level=5'}),
}
# 'real' needs a session of its own: the others are pointed at simulated files.
GROUPS = [['yogafan', 'bare'], ['yogafan-broken', 'thinkpad', 'dell'], ['usb-c', 's540', 'lenovo-wmi'], ['tm1701', 'asus'], ['real']]


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    if value is None:
        path.mkdir()    # reading it fails, like a driver returning an error
    else:
        path.write_text(f'{value}\n')


def start(n, laptops):
    d = OUT / f'shell{n}'
    ext = d / 'home/.local/share/gnome-shell/extensions'
    (ext / 'harness@test').mkdir(parents=True)
    (d / 'run').mkdir(mode=0o700)
    subprocess.run(['cp', '-r', ROOT / ID, ext], check=True)
    (ext / 'harness@test/extension.js').write_text((ROOT / 'tests/harness.js').read_text())
    major = re.search(r'\d+', subprocess.check_output(['gnome-shell', '--version'], text=True))[0]
    (ext / 'harness@test/metadata.json').write_text(json.dumps(
        {'uuid': 'harness@test', 'name': 't', 'description': 't', 'shell-version': [major]}))
    env = {k: v for k, v in os.environ.items() if k not in ('DISPLAY', 'WAYLAND_DISPLAY')}
    env |= {'HOME': f'{d}/home', 'XDG_CONFIG_HOME': f'{d}/home/.config', 'XDG_DATA_HOME': f'{d}/home/.local/share',
            'XDG_CACHE_HOME': f'{d}/home/.cache', 'XDG_RUNTIME_DIR': f'{d}/run', 'GSETTINGS_BACKEND': 'keyfile',
            'TEST_DIR': str(d), 'TEST_LAPTOPS': ' '.join(laptops)}
    seconds = 7
    for name in laptops:
        seconds += 4
        if name == 'real':
            continue
        env['LAPTOP_POWER_SYSFS'] = f'{d}/sys'
        chips, supplies, steps, _ = LAPTOPS[name]
        for i, chip in enumerate(chips):
            for file, value in chip.items():
                write(d / name / f'class/hwmon/hwmon{i}/{file}', value)
        for supply, files in supplies.items():
            for file, value in files.items():
                write(d / name / f'class/power_supply/{supply}/{file}', value)
        for step, script in steps.items():
            write(d / name / f'{step}.sh', script)
            seconds += 5
    command = (f"gsettings set org.gnome.shell enabled-extensions '[\"{ID}\",\"harness@test\"]';"
               'gsettings set org.gnome.shell welcome-dialog-last-shown-version 99;'
               f'timeout {seconds} gnome-shell --headless --virtual-monitor 1280x720')
    log = open(d / 'log', 'wb')
    return d, laptops, subprocess.Popen(['dbus-run-session', '--', 'sh', '-c', command], env=env, stdout=log, stderr=log)


OUT.mkdir()
failed = 0
jobs = [start(n, g) for n, g in enumerate(GROUPS)]
for i, (d, laptops, process) in enumerate(jobs):
    process.wait()
    log = (d / 'log').read_text(errors='replace')
    lines = re.findall(r' T (.*)', log)
    bad = [l for l in log.split('\n') if 'JS ERROR' in l or 'T ERROR' in l or f'{ID}:' in l]
    if 'done' not in lines:
        bad.append(f'shell{i} did not finish')
    want = {f'{n} {step}': line for n in laptops if n != 'real' for step, line in LAPTOPS[n][3].items()}
    got = dict(l.split(' | ', 1) for l in lines if ' | ' in l)
    for step, line in want.items():
        ok = got.get(step) == line
        print('ok  ' if ok else 'FAIL', step, '|', got.get(step))
        if not ok:
            print('     expected', line)
            failed += 1
    if 'real' in laptops:
        line = got.get('real plugged in')
        print('real', line)
        if not line or line.startswith('–'):
            bad.append('no readings from this laptop')
    for l in bad:
        print('FAIL', l[:300])
        failed += 1
print('ALL PASSED' if not failed else f'{failed} FAILED')
sys.exit(bool(failed))
