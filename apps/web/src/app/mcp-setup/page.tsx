import type { Metadata } from 'next';
import { RequireUser } from '@/components/auth-card';
import { McpSetup } from '@/components/mcp-setup';
import { Page } from '@/components/ui';

export const metadata: Metadata = { title: 'Connect AI' };

export default function McpSetupPage() {
  return (
    <Page
      title="Connect your AI assistant"
      intro="Order from Claude, Cursor or any MCP client. The same safety rules apply, and orders still need your yes."
    >
      <RequireUser reason="Sign in to create an access token.">
        <McpSetup />
      </RequireUser>
    </Page>
  );
}
