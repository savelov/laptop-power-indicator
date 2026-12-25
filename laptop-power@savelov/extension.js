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

// hwmon driver -> label of the power reading that is the laptop's total.
//   total:   valid on battery and on the charger
//   charger: what the charger supplies; on battery the battery's power is used
//   charging: power into the battery, if the driver has it (the kernel's can lag)
const DRIVERS = {
    s540_fan: {total: 'System total', charging: 'Into battery'},
    tm1701_fan: {charger: 'AC input (at 20 V)'},
};

const INTERVAL = 2;      // seconds
const AVERAGE = 3;       // power is spiky: average this many readings
const SYSFS = GLib.getenv('LAPTOP_POWER_SYSFS') ?? '/sys';    // changed by the tests
const HWMON = `${SYSFS}/class/hwmon`;
const SUPPLY = `${SYSFS}/class/power_supply`;

const show = (v, unit) => v === null ? '–' : `${v} ${unit}`;
const FORMAT = {
    fan: v => show(v, 'RPM'),
    temp: v => show(v === null ? null : Math.round(v / 1000), '°C'),
    power: v => show(v === null ? null : Math.round(v / 1e6), 'W'),
    throttle: v => v === null ? '–' : `${v}${v === 0 ? ' (no limit)' : ''}`,
};

export default class LaptopPowerExtension extends Extension {
    enable() {
        this._cancel = new Gio.Cancellable();
        this._history = [];
        this._online = null;
        this._busy = false;
        this._chip = null;       // {path, name, sensors}
        this._battery = null;
        this._mains = null;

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
        this._chip = null;
        this._battery = null;
        this._mains = null;
    }

    _buildMenu() {
        this._button.menu.removeAll();
        this._rows.clear();
        // These are part of the Total and Battery rows, not rows of their own.
        const {total, charging} = this._chip ? DRIVERS[this._chip.name] : {};
        const sensors = (this._chip?.sensors ?? []).filter(s => s.label !== total && s.label !== charging);
        const names = [
            'Total',
            ...sensors.filter(s => s.type === 'power').map(s => s.label),
            'Battery',
            ...sensors.filter(s => s.type !== 'power').map(s => s.label),
        ];
        if (!this._chip)
            names.push('Driver');
        for (const name of names) {
            const item = new PopupMenu.PopupMenuItem(name, {reactive: false});
            item.label.x_expand = true;
            const value = new St.Label({text: '–', style: 'margin-left: 24px;'});
            item.add_child(value);
            this._button.menu.addMenuItem(item);
            this._rows.set(name, value);
        }
        if (!this._chip)
            this._rows.get('Driver').text = 'not loaded';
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

    async _findChip(cancel) {
        for (const dir of await this._list(HWMON, cancel)) {
            const path = `${HWMON}/${dir}`;
            // eslint-disable-next-line no-await-in-loop
            const name = await this._text(`${path}/name`, cancel);
            if (!Object.hasOwn(DRIVERS, name ?? ''))
                continue;
            // eslint-disable-next-line no-await-in-loop
            const files = await this._list(path, cancel);
            const sensors = [];
            for (const type of ['power', 'fan', 'temp']) {
                const ids = files.map(f => f.match(`^${type}(\\d+)_input$`)?.[1])
                    .filter(Boolean).sort((a, b) => a - b);
                for (const id of ids) {
                    const base = `${path}/${type}${id}`;
                    // eslint-disable-next-line no-await-in-loop
                    const label = await this._text(`${base}_label`, cancel) ?? `${type} ${id}`;
                    sensors.push({type, label, file: `${base}_input`});
                }
            }
            if (files.includes('throttle_level'))
                sensors.push({type: 'throttle', label: 'Throttle level', file: `${path}/throttle_level`});
            return {path, name, sensors};
        }
        return null;
    }

    // Names differ between laptops (BAT0, BAT1, ADP0, ACAD), types do not.
    async _findSupplies(cancel) {
        let battery = null, mains = null;
        for (const dir of await this._list(SUPPLY, cancel)) {
            const path = `${SUPPLY}/${dir}`;
            // eslint-disable-next-line no-await-in-loop
            const [type, scope] = await Promise.all([
                this._text(`${path}/type`, cancel), this._text(`${path}/scope`, cancel)]);
            if (type === 'Battery' && scope !== 'Device')    // not a mouse or keyboard
                battery ??= path;
            else if (type === 'Mains')
                mains ??= path;
        }
        return [battery, mains];
    }

    async _update(cancel) {
        // The hwmonN number changes when the driver is reloaded.
        if (!this._chip || await this._text(`${this._chip.path}/name`, cancel) !== this._chip.name) {
            const chip = await this._findChip(cancel);
            if (cancel.is_cancelled())
                return;
            if (chip || this._chip) {
                this._chip = chip;
                this._buildMenu();
            }
        }
        if (!this._battery || !this._mains) {
            const found = await this._findSupplies(cancel);
            if (cancel.is_cancelled())
                return;
            [this._battery, this._mains] = found;
        }

        const chip = this._chip;
        const sensors = chip?.sensors ?? [];
        const [online, status, drain, ...values] = await Promise.all([
            this._number(`${this._mains}/online`, cancel),
            this._text(`${this._battery}/status`, cancel),
            this._number(`${this._battery}/power_now`, cancel),
            ...sensors.map(s => this._number(s.file, cancel)),
        ]);
        if (cancel.is_cancelled())
            return;

        const power = label => values[sensors.findIndex(s => s.label === label)] ?? null;
        const source = chip ? DRIVERS[chip.name] : {};
        let total;
        if (source.total)
            total = power(source.total);
        else if (online)
            total = source.charger ? power(source.charger) : null;
        else
            total = drain;

        // Battery power: + charging, − discharging. Left out when the battery is
        // idle, because the kernel can keep an old value then.
        let flow = null;
        if (status === 'Charging')
            flow = (source.charging ? power(source.charging) : null) ?? drain;
        else if (status === 'Discharging')
            flow = online === 0 ? total ?? drain : drain;
        const sign = status === 'Charging' ? '+' : '−';
        const watts = flow ? `, ${sign}${(Math.abs(flow) / 1e6).toFixed(1)} W` : '';

        // Start a new average when the charger is plugged or unplugged. A driver
        // may have no value for a moment then; the last average stays.
        if (online !== this._online || !chip)
            this._history = [];
        this._online = online;
        if (total !== null)
            this._history = [...this._history, total].slice(-AVERAGE);
        const average = this._history.length
            ? this._history.reduce((a, b) => a + b) / this._history.length : null;

        const fans = values.filter((v, i) => sensors[i].type === 'fan' && v !== null);
        const rpm = fans.length ? Math.round(Math.max(...fans) / 100) * 100 : null;

        this._label.text = `${FORMAT.power(average)} · ${FORMAT.fan(rpm)}`;
        this._rows.get('Total').text = `${FORMAT.power(average)}, ${online ? 'charger' : 'battery'}`;
        this._rows.get('Battery').text = `${status ?? '–'}${watts}`;
        sensors.forEach((s, i) => {
            const row = this._rows.get(s.label);
            if (row)
                row.text = FORMAT[s.type](values[i]);
        });
    }
}
