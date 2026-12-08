import { useState } from 'react'
import type { Meta, StoryObj } from '@storybook/nextjs-vite'
import { CredentialDialog } from '.'

const meta = {
  title: 'UI/CredentialDialog',
  component: CredentialDialog,
  args: {
    id: 'example',
    title: 'Connect Intervals.icu',
    description: 'Enter your Intervals.icu API key to connect your workout calendar.',
    helpUrl: 'https://intervals.icu/settings',
    helpLabel: 'Open Intervals.icu settings',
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
export const Mobile: Story = {
  globals: { viewport: { value: 'mobile1', isRotated: false } },
}
export const Garmin: Story = {
  args: {
    title: 'Connect Garmin',
    description: 'Enter your Garmin API key to import activities and health data.',
    helpUrl: 'https://developer.garmin.com/gc-developer-program/personal/personal-api',
    helpLabel: 'Open Garmin Personal API',
    submitLabel: 'Connect',
  },
}

export const Replace: Story = {
  args: { title: 'Replace Intervals.icu API key', submitLabel: 'Save key' },
}

export const SaveOutcomeUnknown: Story = {
  args: {
    error:
      'The save outcome could not be confirmed. The key may have been saved. Check the current connection before replacing again.',
  },
}
