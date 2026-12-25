// Read-only top bar indicator: "8 W · 3100 RPM", details in its menu.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

Gio._promisify(Gio.File.prototype, 'load_contents_async');
Gio._promisify(Gio.File.prototype, 'enumerate_children_async');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async');

// Drivers that know the laptop's total power. Anything else is handled by what it
// reports. Values are labels of the driver's power readings:
//   total:    valid on battery and on the charger
//   charger:  what the charger supplies; on battery the battery's power is used
//   charging: power into the battery (the kernel's own value can lag)
const DRIVERS = {
    s540_fan: {total: 'System total', charging: 'Into battery'},
    tm1701_fan: {charger: 'AC input (at 20 V)'},
};

// Never asked for fans: graphics cards, which should be left asleep.
const GRAPHICS = ['amdgpu', 'radeon', 'nouveau', 'nvidia', 'i915', 'xe'];
// Used only if no other driver reports fans, because they would repeat the same ones.
const SECOND_CHOICE = ['yogafan', 'dell_ddv', 'acpi_fan'];
// CPU temperature: driver -> label (the first reading if that label is missing).
const CPU_TEMP = {k10temp: 'Tctl', zenpower: 'Tdie', coretemp: 'Package id 0'};
const MAX_RPM = 20000;   // more means "no fan" (65535 on ThinkPads)

const INTERVAL = 2;      // seconds
const AVERAGE = 3;       // power is spiky: average this many readings
const RETRY = 15;        // readings between searches while there is no fan
const SYSFS = GLib.getenv('LAPTOP_POWER_SYSFS') ?? '/sys';    // changed by the tests
const HWMON = `${SYSFS}/class/hwmon`;
const SUPPLY = `${SYSFS}/class/power_supply`;

const show = (v, unit) => v === null ? '–' : `${v} ${unit}`;
const FORMAT = {
    fan: v => show(v, 'RPM'),
    temp: v => show(v === null ? null : Math.round(v / 1000), '°C'),
    power: v => show(v === null ? null : Math.round(v / 1e6), 'W'),
    throttle: v => show(v, v === 0 ? '(no limit)' : '').trim(),
};
// "cpu_fan", as the Asus driver calls it -> "CPU fan"
const tidy = label => label.replace(/^([a-z]+)_fan$/, (_, name) =>
    `${['cpu', 'gpu'].includes(name) ? name.toUpperCase() : name[0].toUpperCase() + name.slice(1)} fan`);
const sum = list => list.length ? list.reduce((a, b) => a + b) : null;

export default class LaptopPowerExtension extends Extension {
    enable() {
        this._cancel = new Gio.Cancellable();
        this._history = [];
        this._mode = null;
        this._missing = 0;
        this._busy = false;
        this._found = null;      // what this laptop has, from _search()
        this._listing = null;
        this._age = 0;

        this._button = new PanelMenu.Button(0.5, this.metadata.name);
        this._label = new St.Label({
            text: '…',
            y_align: Clutter.ActorAlign.CENTER,
            style: 'font-feature-settings: "tnum";',
        });
        this._button.add_child(this._label);
        this._rows = new Map();
        this._buildMenu();
        Main.panel.addToStatusArea(this.uuid, this._button);

        this._tick();
        this._timer = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, INTERVAL, () => {
            this._tick();
            return GLib.SOURCE_CONTINUE;
        });
    }

    disable() {
        GLib.source_remove(this._timer);
        this._timer = null;
        this._cancel.cancel();
        this._cancel = null;
        this._button.destroy();
        this._button = null;
        this._label = null;
        this._rows = null;
        this._history = null;
        this._found = null;
    }

    _buildMenu() {
        this._button.menu.removeAll();
        this._rows.clear();
        const sensors = this._found?.sensors ?? [];
        const names = [
            'Total',
            ...sensors.filter(s => s.type === 'power').map(s => s.label),
            'Battery',
            ...sensors.filter(s => s.type !== 'power').map(s => s.label),
            'Fans',
        ];
        for (const name of names) {
            const item = new PopupMenu.PopupMenuItem(name, {reactive: false});
            item.visible = false;
            item.label.x_expand = true;
            const value = new St.Label({style: 'margin-left: 24px;'});
            item.add_child(value);
            this._button.menu.addMenuItem(item);
            this._rows.set(name, {item, value});
        }
    }

    _setRow(name, text) {
        const {item, value} = this._rows.get(name);
        value.text = text ?? '';
        item.visible = text !== null;
    }

    _tick() {
        if (this._busy)
            return;
        this._busy = true;
        const cancel = this._cancel;
        this._update(cancel)
            .catch(e => {
                if (!cancel.is_cancelled())
                    console.error(`${this.uuid}: ${e.message}`);
            })
            .finally(() => {
                if (cancel === this._cancel)
                    this._busy = false;
            });
    }

    async _text(path, cancel) {
        try {
            const [bytes] = await Gio.File.new_for_path(path).load_contents_async(cancel);
            return new TextDecoder().decode(bytes).trim();
        } catch {
            return null;    // not there, or no value right now
        }
    }

    async _number(path, cancel) {
        const text = await this._text(path, cancel);
        return text === null || text === '' ? null : Number(text);
    }

    async _list(path, cancel) {
        try {
            const children = await Gio.File.new_for_path(path).enumerate_children_async(
                'standard::name', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, cancel);
            const names = [];
            for (;;) {
                // eslint-disable-next-line no-await-in-loop
                const infos = await children.next_files_async(100, GLib.PRIORITY_LOW, cancel);
                if (!infos.length)
                    return names.sort();
                names.push(...infos.map(i => i.get_name()));
            }
        } catch {
            return [];
        }
    }

    async _readChip(dir, cancel) {
        const path = `${HWMON}/${dir}`;
        const name = await this._text(`${path}/name`, cancel);
        const files = name ? await this._list(path, cancel) : [];
        const found = [];
        for (const file of files) {
            const [, type, id, kind] = file.match(/^(power|fan|temp)(\d+)_(input|average)$/) ?? [];
            if (!type || (kind === 'average' && files.includes(`${type}${id}_input`)))
                continue;
            found.push({type, id: Number(id), file: `${path}/${file}`, label: `${path}/${type}${id}_label`});
        }
        const order = ['power', 'fan', 'temp'];
        found.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type) || a.id - b.id);
        const sensors = await Promise.all(found.map(async ({type, id, file, label}) => ({
            type, file,
            label: tidy(await this._text(label, cancel) ||
                `${{power: 'Power', fan: 'Fan', temp: 'Temperature'}[type]} ${id}`),
        })));
        if (files.includes('throttle_level'))
            sensors.push({type: 'throttle', label: 'Throttle level', file: `${path}/throttle_level`});
        // Only processors with built-in graphics have this voltage; for them the
        // graphics driver's power covers the whole chip, CPU included.
        const apu = name === 'amdgpu' && files.includes('in1_label');
        return {path, name, sensors, apu};
    }

    async _fanChips(chips, cancel) {
        const working = [];
        await Promise.all(chips.filter(c => !GRAPHICS.includes(c.name)).map(async chip => {
            const fans = await Promise.all(chip.sensors.filter(s => s.type === 'fan')
                .map(s => this._read(s, cancel)));
            if (fans.some(v => v !== null))
                working.push(chip);
        }));
        const first = chips.filter(c => working.includes(c) && !SECOND_CHOICE.includes(c.name));
        if (first.length)
            return first;
        const second = SECOND_CHOICE.find(name => working.some(c => c.name === name));
        return chips.filter(c => working.includes(c) && c.name === second);
    }

    // Look at everything Linux reports and pick what to show.
    async _search(dirs, supplies, cancel) {
        const chips = await Promise.all(dirs.map(dir => this._readChip(dir, cancel)));
        const own = chips.find(c => Object.hasOwn(DRIVERS, c.name ?? ''));
        const driver = own ? DRIVERS[own.name] : {};
        const reading = label => own?.sensors.find(s => s.type === 'power' && s.label === label) ?? null;
        const found = {
            driver: own?.name ?? null,
            total: reading(driver.total),
            charger: reading(driver.charger),
            charging: reading(driver.charging),
            chip: null,
            cpu: null,
            sensors: [],
            batteries: [],
            mains: [],
        };

        let sensors;
        if (own) {
            // These two are part of the Total and Battery rows.
            sensors = own.sensors.filter(s => s !== found.total && s !== found.charging);
            found.used = [own];
        } else {
            const fanChips = await this._fanChips(chips, cancel);
            const apu = chips.find(c => c.apu);
            const power = apu?.sensors.find(s => s.type === 'power');
            const heat = chips.find(c => Object.hasOwn(CPU_TEMP, c.name ?? ''));
            const temps = heat?.sensors.filter(s => s.type === 'temp') ?? [];
            const cpu = temps.find(s => s.label === CPU_TEMP[heat.name]) ?? temps[0];
            if (power)
                found.chip = {...power, label: 'CPU and graphics'};
            if (cpu)
                found.cpu = {...cpu, label: 'CPU'};
            sensors = [
                found.chip,
                ...fanChips.flatMap(c => c.sensors.filter(s => s.type === 'fan')),
                found.cpu,
            ].filter(Boolean);
            found.used = [...fanChips, power && apu, cpu && heat].filter(Boolean);
        }
        // Rows are looked up by label, so make equal labels differ.
        const taken = new Set(['Total', 'Battery', 'Fans']);
        for (const sensor of sensors) {
            let label = sensor.label;
            for (let n = 2; taken.has(label); n++)
                label = `${sensor.label} (${n})`;
            taken.add(label);
            sensor.label = label;
        }
        found.sensors = sensors;

        // Names differ between laptops (BAT0, BAT1, ADP0, ACAD), types do not.
        const usb = [];
        const kinds = await Promise.all(supplies.map(dir => Promise.all([
            this._text(`${SUPPLY}/${dir}/type`, cancel), this._text(`${SUPPLY}/${dir}/scope`, cancel)])));
        kinds.forEach(([type, scope], i) => {
            const list = {Battery: found.batteries, Mains: found.mains, USB: usb}[type];
            if (list && scope !== 'Device')    // not a mouse or keyboard
                list.push(`${SUPPLY}/${supplies[i]}`);
        });
        if (!found.mains.length)
            found.mains = usb;    // some laptops list only their USB-C ports
        return found;
    }

    async _read(sensor, cancel) {
        const value = sensor ? await this._number(sensor.file, cancel) : null;
        if (Number.isNaN(value) || (sensor?.type === 'fan' && (value < 0 || value > MAX_RPM)))
            return null;
        return value;
    }

    async _readBattery(path, cancel) {
        const [status, power, current, voltage] = await Promise.all([
            this._text(`${path}/status`, cancel),
            this._number(`${path}/power_now`, cancel),
            this._number(`${path}/current_now`, cancel),
            this._number(`${path}/voltage_now`, cancel),
        ]);
        const computed = current === null || voltage === null ? null : current * voltage / 1e6;
        const micro = power ?? computed;
        return {status, power: micro === null ? null : Math.abs(micro)};
    }

    async _update(cancel) {
        // Drivers can come and go, and hwmonN numbers change when they do.
        const [dirs, supplies, ...names] = await Promise.all([
            this._list(HWMON, cancel), this._list(SUPPLY, cancel),
            ...(this._found?.used ?? []).map(c => this._text(`${c.path}/name`, cancel)),
        ]);
        if (cancel.is_cancelled())
            return;
        const listing = `${dirs}|${supplies}`;
        const changed = listing !== this._listing || names.some((n, i) => n !== this._found.used[i].name);
        const retry = !this._found?.sensors.some(s => s.type === 'fan') && ++this._age >= RETRY;
        if (changed || retry) {
            const found = await this._search(dirs, supplies, cancel);
            if (cancel.is_cancelled())
                return;
            this._found = found;
            this._listing = listing;
            this._age = 0;
            this._mode = null;
            this._buildMenu();
        }

        const found = this._found;
        const [online, batteries, total, charger, charging, values] = await Promise.all([
            Promise.all(found.mains.map(p => this._number(`${p}/online`, cancel))),
            Promise.all(found.batteries.map(p => this._readBattery(p, cancel))),
            this._read(found.total, cancel),
            this._read(found.charger, cancel),
            this._read(found.charging, cancel),
            Promise.all(found.sensors.map(s => this._read(s, cancel))),
        ]);
        if (cancel.is_cancelled())
            return;

        const status = ['Charging', 'Discharging'].find(s => batteries.some(b => b.status === s)) ??
            batteries[0]?.status ?? null;
        const plugged = online.length ? online.some(v => v > 0) : status !== 'Discharging';
        const powers = wanted => batteries.filter(b => b.power !== null && (!wanted || b.status === wanted))
            .map(b => b.power);
        const drain = sum(powers('Discharging')) ?? sum(powers());

        // The laptop's total if known. Otherwise, on the charger, the processor's
        // power, marked "CPU" because it is only a part.
        let watts = null, part = false;
        if (found.total)
            watts = total;
        else if (!plugged)
            watts = drain;
        else if (found.charger)
            watts = charger;
        else if (found.chip) {
            watts = values[found.sensors.indexOf(found.chip)];
            part = true;
        }
        // Start a new average when the source changes. A driver may have no value
        // for a moment then, or later; the last average stays for a few readings.
        const mode = `${plugged} ${part}`;
        this._missing = watts === null ? this._missing + 1 : 0;
        if (mode !== this._mode || this._missing > AVERAGE)
            this._history = [];
        this._mode = mode;
        if (watts !== null)
            this._history = [...this._history, watts].slice(-AVERAGE);
        const average = this._history.length ? sum(this._history) / this._history.length : null;

        // Battery power: + charging, − discharging. Left out when the battery is
        // idle, because the kernel can keep an old value then.
        let flow = null;
        if (status === 'Charging')
            flow = charging ?? sum(powers('Charging'));
        else if (status === 'Discharging')
            flow = plugged ? drain : total ?? drain;
        const sign = status === 'Charging' ? '+' : '−';

        const fans = values.filter((v, i) => found.sensors[i].type === 'fan' && v !== null);
        const rpm = fans.length ? Math.round(Math.max(...fans) / 100) * 100 : null;

        const label = [];
        if (average !== null)
            label.push(`${part ? 'CPU ' : ''}${FORMAT.power(average)}`);
        if (rpm !== null)
            label.push(FORMAT.fan(rpm));
        if (!label.length) {
            const cpu = found.sensors.findIndex(s => s.type === 'temp');
            label.push(FORMAT.temp(values[cpu] ?? null));
        }
        this._label.text = label.join(' · ');

        this._setRow('Total', average === null || part ? null
            : `${FORMAT.power(average)}, ${plugged ? 'charger' : 'battery'}`);
        this._setRow('Battery', status === null ? null
            : `${status}${flow ? `, ${sign}${(flow / 1e6).toFixed(1)} W` : ''}`);
        this._setRow('Fans', found.sensors.some(s => s.type === 'fan') ? null : 'not reported');
        found.sensors.forEach((s, i) => {
            // Rows without any value stay hidden; ones that had a value keep their place.
            s.seen ||= values[i] !== null;
            this._setRow(s.label, s.seen ? FORMAT[s.type](values[i]) : null);
        });
    }
}
