import { Dialog } from './Dialog.tsx';

const SHORTCUTS: [string, string][] = [
  ['N', 'New task'],
  ['F', 'Focus mode'],
  ['⌘/Ctrl + K', 'Command menu'],
  ['⌘/Ctrl + Enter', 'Complete task (in Focus)'],
  ['Space', 'Start / pause timer (in Focus)'],
  ['?', 'This help'],
  ['Esc', 'Close dialog'],
];

export function ShortcutHelp({ onClose }: { onClose: () => void }) {
  return (
    <Dialog onClose={onClose}>
      <strong>Keyboard shortcuts</strong>
      <table>
        <tbody>
          {SHORTCUTS.map(([keys, action]) => (
            <tr key={keys}>
              <td style={{ paddingRight: 24 }}>
                <kbd>{keys}</kbd>
              </td>
              <td>{action}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Dialog>
  );
}
