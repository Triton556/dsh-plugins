// What the bridge can do beyond looking, clicking and typing. Each ability is a file of its
// own and brings its commands; nothing else in the extension knows of it. To add one: write
// the file, name it here, give it a function in plugin/program/api.js, a line in help.txt
// and a case in test/program-e2e.mjs.
//
// A file exports `commands(kit)` -> { op: (request) => answer } and may export
// `session(tab)`, called when the debugger was attached to a tab, and `agentEnded(agentId)`.
// The kit holds what commands.js shares: actOnTab, readTab, onTarget, targetOf.

import * as downloads from './downloads.js';
import * as drag from './drag.js';
import * as history from './history.js';
import * as log from './log.js';
import * as pdf from './pdf.js';
import * as phone from './phone.js';
import * as video from './video.js';

const ALL = [downloads, drag, history, log, pdf, phone, video];

export const abilityCommands = (kit) => Object.assign({}, ...ALL.map((ability) => ability.commands(kit)));
export const abilitySession = (tab) => { for (const ability of ALL) ability.session?.(tab); };
export const abilitiesAgentEnded = (agentId) => Promise.all(ALL.map((ability) => ability.agentEnded?.(agentId)));
