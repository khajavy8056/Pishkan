#!/usr/bin/env python3
"""Guard the web/Android parity of the assistant contract.

The assistant is the only feature whose contract is rendered by two clients
written in different languages. A rename on the server (a draft endpoint, a
card type, the `awaiting_confirmation` stage) is caught by the API tests for
the *server*, but nothing else fails when the Flutter side keeps calling the
old name — the app simply shows a draft that never leaves «collecting».

This check asserts that the Dart client still speaks the same draft lifecycle
and card vocabulary as the API. It is deliberately a list of exact strings:
they are the parts of the contract that must match, and a new one is easy to
add next to the rest.

Usage:
    python3 tools/checks/dart_assistant_contract.py
"""

from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
LIB = ROOT / 'apps' / 'mobile' / 'lib'

SERVICES = LIB / 'services' / 'services.dart'
SCREEN = LIB / 'screens' / 'assistant.dart'
MODELS = LIB / 'models' / 'models.dart'

# (file, required substring, why it matters)
REQUIREMENTS: list[tuple[Path, str, str]] = [
    (SERVICES, "'/api/assistant/draft'", 'without this route the app cannot create or read a draft'),
    (SERVICES, "'/api/assistant/draft/preview'", 'the server-side preview is not called from the app'),
    (SERVICES, "'/api/assistant/draft/confirm'", 'the only real-creation path is missing from the app'),
    (SERVICES, "'/api/assistant/draft/cancel'", 'cancelling a draft is not possible from the app'),
    (SERVICES, "'/api/assistant/draft/documents'", 'attaching a document to a draft is not possible from the app'),
    (SERVICES, "'confirm': true", 'the explicit-confirm flag is not sent'),
    (MODELS, "'awaiting_confirmation'", 'the app does not recognise the awaiting-confirmation stage'),
    (MODELS, "'collecting'", 'the app does not recognise the information-collection stage'),
    (SCREEN, 'awaitingConfirmation', 'the awaiting-confirmation stage is not used in the UI'),
    (SCREEN, "'تأیید و ثبت نهایی'", 'the explicit confirm button is not in the UI'),
    (SCREEN, "pickDocumentFile", 'document upload in a draft is gone from the app'),
    (MODELS, 'class AssistantDraft', 'the draft model is gone from the app'),
    (MODELS, 'class AssistantAction', 'the server-action model is gone from the app'),
    (MODELS, 'class AssistantCard', 'the structured-card model is gone from the app'),
]

# Every card type the server can send; the Dart screen must know each one, or
# that answer renders as an empty bubble on Android while the web shows it.
CARD_TYPES = ['service', 'case', 'invoice', 'wallet', 'profile', 'ticket', 'catalog']


def main() -> int:
    failures: list[str] = []
    for path, needle, why in REQUIREMENTS:
        text = path.read_text(encoding='utf-8')
        if needle not in text:
            failures.append(f'{path.relative_to(ROOT)}: needle {needle!r} not found — {why}')

    screen = SCREEN.read_text(encoding='utf-8')
    models = MODELS.read_text(encoding='utf-8')
    for card in CARD_TYPES:
        # The model recognises the wire value; the screen renders the getter.
        getter = 'is' + card.capitalize()
        if f"type == '{card}'" not in models:
            failures.append(
                f'{MODELS.relative_to(ROOT)}: card type {card} is not recognised by the model — '
                'this answer renders empty on Android while the web shows it',
            )
        if getter not in screen:
            failures.append(
                f'{SCREEN.relative_to(ROOT)}: card {card} is not rendered in the UI ({getter} unused)',
            )

    if failures:
        print(f'dart assistant contract: {len(failures)} problem(s)')
        for failure in failures:
            print(f'  ✗ {failure}')
        return 1
    print(f'dart assistant contract: ok ({len(REQUIREMENTS) + len(CARD_TYPES)} invariant(s) checked)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
