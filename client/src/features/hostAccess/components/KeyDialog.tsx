import type { ReactElement } from 'react';
import { useState } from 'react';

import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { describeFailure } from '@/lib/failure';

import { useSetServerKey } from '../api/queries';
import type { KeySetResult, ServerRow } from '../api/types';
import { keyProblem } from '../logic/serverForm';
import { KeyConnectStage } from './KeyConnectStage';
import { KeyField } from './KeyField';

/**
 * Set or replace a server's key from Settings › Secrets › Server access (2). It sends the same
 * call as the key field of the SSH entry's server dialog, so both places show the same state. The
 * call also connects: the dialog stays open on what came back (the login, or the host key to
 * confirm: KeyConnectStage). The key is write-only: it is checked as it is left, sent once, and
 * dropped with the dialog.
 */
export const KeyDialog = ({
  server,
  onClose,
  onSaved,
}: {
  readonly server: ServerRow;
  readonly onClose: () => void;
  readonly onSaved: (server: ServerRow) => void;
}): ReactElement => {
  const setKey = useSetServerKey();
  const [privateKey, setPrivateKey] = useState('');
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const [result, setResult] = useState<KeySetResult | null>(null);
  // fixed at open: the key this call sets turns hasKey on, which must not rename the dialog
  const [replacing] = useState(server.hasKey);
  let submitLabel = replacing ? 'Replace key' : 'Set key';
  if (setKey.isPending) {
    submitLabel = 'Setting key and connecting…';
  }
  const save = (): void => {
    const found = privateKey.trim() === '' ? 'Paste the private key.' : keyProblem(privateKey);
    setProblem(found ?? undefined);
    if (found !== null) {
      return;
    }
    setKey.mutate(
      { id: server.id, privateKey },
      {
        onSuccess: (saved) => {
          onSaved(saved);
          setResult(saved);
          setPrivateKey('');
        },
        onError: (error) => setProblem(describeFailure(error).message),
      },
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      title={`${replacing ? 'Replace key' : 'Set key'} for ${server.name}`}
      busy={setKey.isPending}
      focusFirstField
      footer={
        result === null ? (
          <>
            <Button variant="secondary" disabled={setKey.isPending} onClick={onClose}>
              Cancel
            </Button>
            <Button disabled={setKey.isPending} onClick={save}>
              {submitLabel}
            </Button>
          </>
        ) : (
          <Button onClick={onClose}>Close</Button>
        )
      }
    >
      {result === null ? null : <KeyConnectStage result={result} />}
      {result !== null || server.keyFingerprint === null ? null : (
        <p className="m-0 text-ui text-prose">
          Current:{' '}
          <span className="font-mono text-small [overflow-wrap:anywhere]">
            {server.keyFingerprint}
          </span>
        </p>
      )}
      {result === null ? (
        <KeyField
          label={replacing ? 'New private key' : 'Private key'}
          value={privateKey}
          onValueChange={(value) => {
            setPrivateKey(value);
            setProblem(undefined);
          }}
          onBlur={() => setProblem(keyProblem(privateKey) ?? undefined)}
          problem={problem}
          hint="Paste the private key; the hub keeps it sealed and never shows it again. Setting it also connects."
        />
      ) : null}
    </Dialog>
  );
};
