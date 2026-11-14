import { Link } from '../../app/router';
import { RECIPE } from './recipe';

/** "The recipe" (design 24): six moves for writing a scenario, each with one line, each opening its article. */
export function Recipe() {
  return (
    <section className="card help-recipe" aria-label="The recipe">
      <div className="help-recipe__head">
        <h2>The recipe: build any scenario in six moves</h2>
        <span>Same recipe, different situations</span>
      </div>
      <ol className="help-recipe__tiles">
        {RECIPE.map((move) => (
          <li key={move.n}>
            <Link className="help-tile" to={`/help/${move.slug}`}>
              <span className="help-tile__n">{String(move.n).padStart(2, '0')}</span>
              <span className="help-tile__title">{move.title}</span>
              <span className="help-tile__line">{move.line}</span>
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}
