// Every UI file as a Bun file import: dev resolves to the path on disk, `bun build --compile` embeds the bytes
// (ADR-101 static UI, mac/build.sh --release). static.ts serves only names present here.

import t0 from '../web/terminal.css' with { type: 'file' }
import t1 from '../web/terminal.html' with { type: 'file' }
import t2 from '../web/terminal.js' with { type: 'file' }
import f0 from '../web/api.js' with { type: 'file' }
import f27 from '../web/astryx.css' with { type: 'file' }
import f28 from '../web/astryx.html' with { type: 'file' }
import f29 from '../web/astryx.js' with { type: 'file' }
import f1 from '../web/app.js' with { type: 'file' }
import f2 from '../web/approval-card-view.js' with { type: 'file' }
import f3 from '../web/approvals.css' with { type: 'file' }
import f4 from '../web/approvals.html' with { type: 'file' }
import f5 from '../web/approvals.js' with { type: 'file' }
import f6 from '../web/backend-badge-mount.js' with { type: 'file' }
import f7 from '../web/backend-badge.js' with { type: 'file' }
import f8 from '../web/components.css' with { type: 'file' }
import f9 from '../web/demo.js' with { type: 'file' }
import f10 from '../web/dom.js' with { type: 'file' }
import f11 from '../web/effort.js' with { type: 'file' }
import f12 from '../web/git-panel-mount.js' with { type: 'file' }
import f13 from '../web/git-panel-view.js' with { type: 'file' }
import f14 from '../web/index.html' with { type: 'file' }
import f15 from '../web/key-screen.js' with { type: 'file' }
import f26 from '../web/lang-switch.js' with { type: 'file' }
import f16 from '../web/keyboard-wire.js' with { type: 'file' }
import f17 from '../web/mode-control.js' with { type: 'file' }
import f18 from '../web/mode-state.js' with { type: 'file' }
import f19 from '../web/model.js' with { type: 'file' }
import fVoiceMic from '../web/voice-mic.js' with { type: 'file' }
import fPrettify from '../web/prettify.js' with { type: 'file' }
import fRoutines from '../web/routines.js' with { type: 'file' }
import f20 from '../web/panels.js' with { type: 'file' }
import f21 from '../web/shortcuts.js' with { type: 'file' }
import f22 from '../web/step-groups.js' with { type: 'file' }
import f23 from '../web/styles.css' with { type: 'file' }
import f24 from '../web/tasks-list.js' with { type: 'file' }

export const WEB_FILES: Readonly<Record<string, string>> = {
  'terminal.css': t0,
  'terminal.html': t1 as unknown as string,
  'terminal.js': t2,
  'api.js': f0,
  'voice-mic.js': fVoiceMic,
  'astryx.css': f27,
  'astryx.html': f28,
  'astryx.js': f29,
  'app.js': f1,
  'approval-card-view.js': f2,
  'approvals.css': f3,
  'approvals.html': f4,
  'approvals.js': f5,
  'backend-badge-mount.js': f6,
  'backend-badge.js': f7,
  'components.css': f8,
  'demo.js': f9,
  'dom.js': f10,
  'effort.js': f11,
  'git-panel-mount.js': f12,
  'git-panel-view.js': f13,
  'index.html': f14,
  'key-screen.js': f15,
  'lang-switch.js': f26,
  'keyboard-wire.js': f16,
  'mode-control.js': f17,
  'mode-state.js': f18,
  'model.js': f19,
  'panels.js': f20,
  'prettify.js': fPrettify,
  'routines.js': fRoutines,
  'shortcuts.js': f21,
  'step-groups.js': f22,
  'styles.css': f23,
  'tasks-list.js': f24,
}
