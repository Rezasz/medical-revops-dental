import type { TodayResponse } from '@contracts';
import { bookedTile, handledTile, openTimeTile, waitingTile, type TileLine } from './model';

function Tile({ label, tile, accent }: { label: string; tile: TileLine; accent?: boolean }) {
  return (
    <div className={`today-tile ${accent ? 'today-tile--accent' : ''}`}>
      <span className="today-tile__label">{label}</span>
      <span className="today-tile__value">{tile.value}</span>
      <span className={`today-tile__line ${tile.tone === 'danger' ? 'today-tile__line--danger' : ''}`}>{tile.line}</span>
    </div>
  );
}

/** The four numbers: handled by the assistant, visits booked, waiting on a person, open chair time. */
export function Tiles({ today }: { today: TodayResponse }) {
  return (
    <div className="today-tiles">
      <Tile label="Handled by the assistant" tile={handledTile(today)} accent />
      <Tile label="Visits booked by text, chat & phone" tile={bookedTile(today)} />
      <Tile label="Waiting on a person" tile={waitingTile(today)} />
      <Tile label="Open chair time today" tile={openTimeTile(today)} />
    </div>
  );
}
