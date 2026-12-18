import * as projectsApi from '../api/projects.js';
import { deleteAllLocal, deleteLocal, exportAllLocal } from '../local/projects.js';
import { DialogBuilder } from './dialog-builder.js';
import { refreshSideNav } from './side-nav.js';

const LOCAL_DB_NAME = 'pond-local';

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const errorText = err => err?.body?.error || err?.message || 'Unknown error';

async function hasLocalDb() {
  if (typeof indexedDB === 'undefined') return false;
  if (typeof indexedDB.databases !== 'function') return true;
  try {
    return (await indexedDB.databases()).some(db => db.name === LOCAL_DB_NAME);
  } catch {
    return true;
  }
}

async function readLocalProjects() {
  try {
    if (!(await hasLocalDb())) return [];
    return await exportAllLocal();
  } catch (err) {
    console.error('Failed to read guest data', err);
    return [];
  }
}

export async function offerMigration() {
  const projects = await readLocalProjects();
  if (projects.length === 0) return;

  const trashed = projects.filter(p => p.deletedAt).length;
  const counts = trashed
    ? `${plural(projects.length - trashed, 'project')} (and ${trashed} in the trash)`
    : plural(projects.length, 'project');

  new DialogBuilder()
    .title('Move your guest projects?')
    .description(
      `This browser has ${counts} from guest mode. Move ${projects.length === 1 ? 'it' : 'them'} into your account, or keep ${projects.length === 1 ? 'it' : 'them'} here and decide at the next sign-in.`
    )
    .button('Discard', { style: 'danger', onClick: instance => confirmDiscard(instance, projects.length) })
    .button(null)
    .button('Not now', { close: true })
    .button('Move to account', { id: 'move', submit: true, onClick: instance => migrate(instance, projects) })
    .show();
}

async function migrate(instance, projects) {
  instance.setError('');
  const failed = [];
  const messages = [];

  for (const project of projects) {
    let created;
    try {
      created = await projectsApi.importProject(project, null, { migrate: true });
    } catch (err) {
      console.error(`Failed to migrate project ${project.id}`, err);
      failed.push(project);
      messages.push(`"${project.name}": ${errorText(err)}`);
      continue;
    }
    if (project.deletedAt)
      await projectsApi.moveToTrash(created.id).catch(err => {
        console.error(`Failed to trash migrated project ${created.id}`, err);
        messages.push(`"${project.name}" was moved but not put in the trash: ${errorText(err)}`);
      });

    await deleteLocal(project.id).catch(err => console.error(`Failed to remove guest project ${project.id}`, err));
  }

  await refreshSideNav();

  if (messages.length === 0) {
    instance.close();
    return;
  }
  const kept = failed.length ? ` ${plural(failed.length, 'project')} stayed in this browser.` : '';
  instance.setError(`${messages.join('; ')}.${kept}`);
  projects.splice(0, projects.length, ...failed);
  if (failed.length === 0) instance.setButtonHidden('move', true);
}

function confirmDiscard(offer, count) {
  new DialogBuilder()
    .title('Discard guest projects?')
    .description(`Delete ${plural(count, 'project')} from this browser? This cannot be undone.`)
    .button('Cancel', { close: true })
    .button('Discard', {
      style: 'danger',
      onClick: async instance => {
        try {
          await deleteAllLocal();
        } catch (err) {
          instance.setError(errorText(err));
          return;
        }
        instance.close();
        offer.close();
      },
    })
    .show();
}
