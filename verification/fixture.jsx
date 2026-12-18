import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import RadioGroup from '@fixture/radio';

function ContactForm() {
  const [selection, setSelection] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [status, setStatus] = useState('');

  function submit(event) {
    event.preventDefault();
    if (selection === '') {
      setStatus('Choose a contact method');
      return;
    }
    setSubmitted(selection);
    setStatus('Submitted');
  }

  return (
    <form onSubmit={submit}>
      <label>
        Contact name <input name="contactName" />
      </label>
      <RadioGroup
        name="contactMethod"
        label="Contact method (required)"
        options={[
          { value: 'email', label: 'Email' },
          { value: 'phone', label: 'Phone' },
        ]}
        value={selection}
        onChange={setSelection}
      />
      <button type="submit">Submit</button>
      <p role="status">{status}</p>
      <p data-testid="submitted-method">{submitted}</p>
    </form>
  );
}

createRoot(document.getElementById('root')).render(<ContactForm />);
