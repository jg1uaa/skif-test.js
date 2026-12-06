// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 SASANO Takayoshi <uaa@uaa.org.uk>

import { EventQueue } from "./queue.js";
import { HIDDevice } from "./hiddevice.js";
import { DSRSignal } from "./uart-dsr.js";
import { SKIFprotocol } from "./uart-skif.js";
import { table_en, table_jp, Decoder } from "./table.js";

let basetime_ms = 100;

const queue = new EventQueue();
let device = null;
let decoder = null;

let last_sw = -1;
let runningTimer = null;
let firstEvent = true;

const DIT_TOO_SHORT = "X";
const DIT_GOOD = ".";
const DIT_OR_DAH = "?";
const DAH_GOOD = "-";
const DAH_TOO_LONG = "=";

const SPACE_TOO_SHORT = "x";
const SPACE_GOOD = "_";
const SPACE_TOO_LONG = "!";
const CHAR_SPACE = "~";
const WORD_SPACE = "#";
const DECODE_TIMEOUT = "|";

const isWordSpace = (c) => (c == WORD_SPACE || c == DECODE_TIMEOUT)
const isDecodeFinish = (c) => (c == CHAR_SPACE || isWordSpace(c))

const normal_def = {
    dit_too_short: 0.5,
    dit_good: 1.5,
    dit_or_dah: 2,
    dah_good: 6,
    space_too_short: 0.5,
    space_good: 1.5,
    space_too_long: 2,
    char_space: 5,
    timeout: 14 // at least dah_good + 1
};

const ddef = normal_def;
let decode_buffer = "";
let display = "";
let lang = "";

function print(obj) {
    const output = document.getElementById("output");
    const [str, isHighlight] = Array.isArray(obj) ? obj : [obj, false];

    if (!output) return;

    if (str == null) {
        output.textContent = "";
    } else if (isHighlight) {
        const span = document.createElement("span");
        span.className = "highlight";
        span.textContent = str;
        output.append(span);
    } else {
        output.append(str);
    }

    window.scrollTo(0, document.body.scrollHeight);
}

function decode_display(c)
{
    if (isDecodeFinish(c)) {
        print(decoder.decode(decode_buffer));
    }

    if (isWordSpace(c)) {
        print((lang == "JP") ? "　" : " ");
    }
}

function simple_display(c)
{
    if (c != SPACE_GOOD && !isDecodeFinish(c)) {
        print(c);
    }

    if (isDecodeFinish(c)) {
        print(" [");
        print(decoder.decode(decode_buffer));
        print("] ");
    }

    if (c == WORD_SPACE) {
        print(" [space] ");
    }

    if (c == DECODE_TIMEOUT) {
        print("\n");
    }
}

function verbose_display(c, msec, dotratio)
{
    const n = dotratio ? (msec / basetime_ms) : msec;

    print(c + " " + n.toFixed(3) + "\n");

    if (isDecodeFinish(c)) {
        print("* " + decode_buffer + " [");
        print(decoder.decode(decode_buffer));
        print("]\n\n");
    }
}

function push_status(state, msec) {
    let c = "";

    if(state) {
        if (msec < basetime_ms * ddef.dit_too_short) c = DIT_TOO_SHORT;
        else if (msec < basetime_ms * ddef.dit_good) c = DIT_GOOD;
        else if (msec < basetime_ms * ddef.dit_or_dah) c = DIT_OR_DAH;
        else if (msec < basetime_ms * ddef.dah_good) c = DAH_GOOD;
        else c = DAH_TOO_LONG;
    } else {
        if (msec < basetime_ms * ddef.space_too_short) c = SPACE_TOO_SHORT;
        else if (msec < basetime_ms * ddef.space_good) c = SPACE_GOOD;
        else if (msec < basetime_ms * ddef.space_too_long) c = SPACE_TOO_LONG;
        else if (msec < basetime_ms * ddef.char_space) c = CHAR_SPACE;
        else if (msec < basetime_ms * ddef.timeout) c = WORD_SPACE;
        else c = DECODE_TIMEOUT;
    }

    if (c != SPACE_GOOD && !isDecodeFinish(c)) {
        decode_buffer += c;
    }

    switch (display) {
    case "decodeonly":
        decode_display(c);
        break;
    case "verbose":
        verbose_display(c, msec, false);
        break;
    case "verbose-dot":
        verbose_display(c, msec, true);
        break;
    default:
        simple_display(c);
        break;
    }

    if (isDecodeFinish(c)) {
        decode_buffer = "";
    }
}

async function do_main() {
    while (true) {
        const event = await queue.pop();

        // event has come, stop the timer immediately
        if (runningTimer) {
            clearTimeout(runningTimer);
            runningTimer = null;
        }

        if (event.isTimeout) {
            const next_sw = last_sw ? 0 : 1;
            push_status(next_sw, basetime_ms * ddef.timeout);
            last_sw = next_sw;
            continue;
        }

        if (event.state != last_sw) {
            // clear "Ready" status
            if (firstEvent) {
                print(null);
                firstEvent = false;
                if (event.state == 0) {
                    last_sw = event.state;
                    continue;
                }
            }

            push_status(event.state, event.elapsed_time_ms);
            last_sw = event.state;
        }

        // invoke timer (for detect timeout)
        runningTimer = setTimeout(function() {
            queue.push({ isTimeout: true });
        }, basetime_ms * ddef.timeout);
    }
}

async function main() {
    const startBtn = document.getElementById("start-btn");
    if (startBtn) startBtn.disabled = true;
    
    const wpm_ui = document.getElementById("wpm");
    const wpm = wpm_ui ? parseInt(wpm_ui.value, 10) : 12;

    basetime_ms = 1200 / wpm;

    lang = document.querySelector('input[name="lang"]:checked').value;
    display = document.querySelector('input[name="display"]:checked').value;
    const iface = document.querySelector('input[name="interface"]:checked').value;
    
    decoder = new Decoder((lang == "JP") ? table_jp : table_en);
    if (iface == "dsr") device = new DSRSignal(queue);
    else if (iface == "skif") device = new SKIFprotocol(queue);
    else device = new HIDDevice(queue);

    try {
        await device.open();
        print("ready.\n\n");
        await do_main();
    } catch (error) {
        print("not ready. (reload to retry)\n\n");
    }
}

function save()
{
    // create filename, log content
    const date = new Date();
    const log_date = new Intl.DateTimeFormat('ja-JP', {
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        hour12: false
    }).format(date).replace(/\D/g, '');
    const log_name = `skif_log_${log_date}.txt`;
    const log_content = output.textContent;

    // avoid empty log
    if (!log_content) return;

    const blob = new Blob([log_content], { type: 'text/plain' });

    // save it
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = log_name;
    a.click();

    URL.revokeObjectURL(a.href);
}

function clear()
{
    if (runningTimer) {
        clearTimeout(runningTimer);
        runningTimer = null;
    }

    decode_buffer = "";
    last_sw = -1;
    firstEvent = true;

    print(null);
}

window.addEventListener("DOMContentLoaded", () => {
    const startBtn = document.getElementById("start-btn");
    startBtn.addEventListener("click", async () => await main());

    const saveBtn = document.getElementById("save-btn");
    saveBtn.addEventListener("click", save);

    const clearBtn = document.getElementById("clear-btn");
    clearBtn.addEventListener("click", clear);

    const urlParams = new URLSearchParams(window.location.search);

    if (urlParams.has("wpm")) {
        const wpm_ui = document.getElementById("wpm");
        if (wpm_ui) wpm_ui.value = urlParams.get("wpm");
    }

    if (urlParams.has("lang")) {
        const lang = urlParams.get("lang");
        const radio = document.querySelector(`input[name="lang"][value="${lang}"]`);
        if (radio) radio.checked = true;
    }

    if (urlParams.has("display")) {
        const display = urlParams.get("display");
        const radio = document.querySelector(`input[name="display"][value="${display}"]`);
        if (radio) radio.checked = true;
    }

    if (urlParams.has("interface")) {
        const iface = urlParams.get("interface");
        const radio = document.querySelector(`input[name="interface"][value="${iface}"]`);
        if (radio) radio.checked = true;
    }
});
