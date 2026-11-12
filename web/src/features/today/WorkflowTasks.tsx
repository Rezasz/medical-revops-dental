import type { TodayResponse } from '@contracts';
import { Link } from '../../app/router';
import { Card, Empty } from '../../ui';
import { taskLine, taskPath } from './model';

/** Open workflow task items by team; a row opens the inbox's operations items of that team. */
export function WorkflowTasks({ tasks }: { tasks: TodayResponse['workflow_tasks'] }) {
  return (
    <Card className="today-card today-tasks" title={<h2>Workflow tasks</h2>}>
      {tasks.length === 0 ? (
        <Empty>No workflow tasks are waiting.</Empty>
      ) : (
        <ul className="today-list">
          {tasks.map((t) => (
            <li key={t.team_key}>
              <Link to={taskPath(t.team_key)} className="today-booking">
                <span className="today-booking__text" dir="auto">
                  {taskLine(t.count, t.team_name)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
