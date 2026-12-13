import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { OtpInput } from '../src/components/OtpInput';

function Harness() {
  const [code, setCode] = useState('');
  return <OtpInput value={code} onChange={setCode} length={6} />;
}

describe('OTP entry', () => {
  it('supports paste and keyboard autofill using a single field with the configured number of cells', () => {
    const { container } = render(<Harness />);
    const input = screen.getByLabelText('کد تأیید') as HTMLInputElement;
    expect(input.autocomplete).toBe('one-time-code');
    // Do not put a native maxLength on the single backing input: browser paste
    // and SMS autofill must be allowed to deliver the whole code at once.
    expect(input.maxLength).toBe(-1);
    fireEvent.change(input, { target: { value: '۱۲۳۴۵۶' } });
    expect(input.value).toBe('123456');
    expect(container.querySelectorAll('[aria-hidden="true"] span')).toHaveLength(6);
    expect(container.textContent).toContain('123456');
  });
});
