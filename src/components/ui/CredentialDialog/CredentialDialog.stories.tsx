import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { CredentialDialog } from '.'

const meta = {
  title: 'UI/CredentialDialog',
  component: CredentialDialog,
  args: {
    id: 'example',
    title: 'Connect Intervals.icu',
    description: 'Check calendar access before saving your personal key.',
    helpUrl: 'https://intervals.icu/settings',
    helpLabel: 'How to get an Intervals.icu API key',
    privacyNote: 'Stored encrypted. Saved keys cannot be viewed again.',
    submitLabel: 'Connect',
    value: '',
    pending: false,
    onChange: () => {},
    onClose: () => {},
    onSubmit: (event) => event.preventDefault(),
  },
  render: function Example(args) {
    const [value, setValue] = useState(args.value)
    return <CredentialDialog {...args} value={value} onChange={setValue} />
  },
} satisfies Meta<typeof CredentialDialog>
export default meta
type Story = StoryObj<typeof meta>
export const Connect: Story = {}
export const InvalidKey: Story = {
  args: { error: 'This key was rejected. Check your personal API key.' },
}
export const Checking: Story = { args: { pending: true } }
export const Garmin: Story = {
  args: {
    title: 'Connect Garmin',
    description: 'Import your activities and health data.',
    helpUrl: 'https://developer.garmin.com/gc-developer-program/personal/personal-api',
    helpLabel: 'How to get a Garmin API key',
    submitLabel: 'Connect',
  },
}

export const SetupGuidance: Story = {
  args: {
    children: (
      <details>
        <summary>Setup &amp; Garmin delivery</summary>
        <p>
          Enable Upload planned workouts in Intervals.icu. Check the workout on your watch; receipt
          remains unverified.
        </p>
      </details>
    ),
  },
}

export const SaveOutcomeUnknown: Story = {
  args: {
    error:
      'The save outcome could not be confirmed. The key may have been saved. Check the current connection before replacing again.',
  },
}
