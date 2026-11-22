'use strict';

// JSON API dispatcher. server.js only does security checks, static files and
// dispatch; this module owns the /api/* routing and delegates to the route
// modules (chat, projects, settings, swarm, models).

const { readJsonBody } = require('./http');
const chatRoutes = require('./chat');
const projectRoutes = require('./projects');
const settingsRoutes = require('./settings');
const swarmRoutes = require('./swarm');
const { getModels } = require('./models');
const skillsRoutes = require('./skills');
const connectorRoutes = require('./connectors');

/**
 * Handle one /api/* request. Returns { status?, json } for server.js to send,
 * or undefined when a route handled the response directly (streaming).
 */
async function routeApi({ method, pathname, query, req, res, store, o, connectors, mcp }) {
  const parts = pathname.split('/').filter(Boolean); // e.g. ['api','projects','id']

  // E1/E3: usage/account/data are handled by server.js after routeApi
  // (they need the ledger + apiKey); don't 404 them here.
  if (pathname.startsWith('/api/usage') ||
      pathname.startsWith('/api/account') ||
      pathname.startsWith('/api/data/')) {
    return null;
  }

  // GET /api/health
  if (method === 'GET' && pathname === '/api/health') {
    return { json: { ok: true } };
  }

  // settings
  if (pathname === '/api/settings') {
    if (method === 'GET') return { json: settingsRoutes.getSettings(store, o) };
    if (method === 'PUT') {
      const body = await readJsonBody(req);
      return { json: settingsRoutes.putSettings(store, o, body) };
    }
    return { status: 405, json: { error: 'method not allowed' } };
  }

  // models
  if (pathname === '/api/models') {
    if (method !== 'GET') return { status: 405, json: { error: 'method not allowed' } };
    try {
      const force = query.get('refresh') === '1';
      return { json: await getModels(store, o, force, { connectors, mcp }) };
    } catch (err) {
      return { status: 502, json: { error: err.message || 'model list unavailable' } };
    }
  }

  // ---- connectors (C1/C5) — shared store + mcp manager from server.js
  if (connectorRoutes.handle && pathname.startsWith('/api/connectors')) {
    const body = ['POST', 'PUT'].includes(method) ? await readJsonBody(req) : null;
    const out = await connectorRoutes.handle({ method, pathname, query, body, store: connectors, opts: o, connectors, mcp });
    if (out) {
      if (out.status !== undefined) return out;
      return { json: out.json };
    }
    // fall through to 404 below
  }

  // ---- swarm
  if (pathname === '/api/swarm/repos') {
    if (method !== 'GET') return { status: 405, json: { error: 'method not allowed' } };
    return { json: swarmRoutes.reposJson(store, o) };
  }
  if (pathname === '/api/swarm/info') {
    if (method !== 'GET') return { status: 405, json: { error: 'method not allowed' } };
    return swarmRoutes.swarmResponse(swarmRoutes.runSwarm(swarmRoutes.effectiveFlintRoot(store, o), ['info']));
  }
  if (pathname === '/api/swarm/status' || pathname === '/api/swarm/landed' ||
      pathname === '/api/swarm/parked' || pathname === '/api/swarm/activity') {
    if (method !== 'GET') return { status: 405, json: { error: 'method not allowed' } };
    const repo = query.get('repo');
    if (!repo) return { status: 400, json: { error: 'repo is required' } };
    if (!swarmRoutes.knownRepo(store, o, repo)) {
      return { status: 400, json: { error: 'unknown repo' } };
    }
    const args = [];
    if (pathname === '/api/swarm/status') args.push('status', '--repo', repo);
    else if (pathname === '/api/swarm/landed') args.push('landed', '--repo', repo, '--limit', '20');
    else if (pathname === '/api/swarm/parked') args.push('parked', '--repo', repo, '--limit', '20');
    else args.push('activity', '--repo', repo);
    return swarmRoutes.swarmResponse(swarmRoutes.runSwarm(swarmRoutes.effectiveFlintRoot(store, o), args));
  }
  // Read-only views and queue actions added for the Swarm control room. Each
  // handler validates the repo against swarm/configs and shells out to bridge.py.
  {
    const gets = {
      '/api/swarm/report': swarmRoutes.report,
      '/api/swarm/review': swarmRoutes.review,
      '/api/swarm/evidence': swarmRoutes.evidence,
      '/api/swarm/receipts': swarmRoutes.receipts,
      '/api/swarm/grind-cmd': swarmRoutes.grindCmd,
    };
    const posts = {
      '/api/swarm/interview': swarmRoutes.interview,
      '/api/swarm/interview-queue': swarmRoutes.interviewQueue,
      '/api/swarm/parked-dismiss': swarmRoutes.parkedDismiss,
      '/api/swarm/queue/retry': swarmRoutes.queueRetry,
      '/api/swarm/queue/requeue': swarmRoutes.queueRequeue,
    };
    if (gets[pathname]) {
      if (method !== 'GET') return { status: 405, json: { error: 'method not allowed' } };
      return gets[pathname](store, o, query);
    }
    if (posts[pathname]) {
      if (method !== 'POST') return { status: 405, json: { error: 'method not allowed' } };
      return posts[pathname](store, o, await readJsonBody(req));
    }
  }
  if (pathname === '/api/swarm/task') {
    if (method !== 'POST') return { status: 405, json: { error: 'method not allowed' } };
    const body = await readJsonBody(req);
    const repo = typeof body.repo === 'string' ? body.repo : '';
    const title = typeof body.title === 'string' ? body.title : '';
    if (!title.trim()) return { status: 400, json: { error: 'title is required' } };
    if (!repo) return { status: 400, json: { error: 'repo is required' } };
    const known = swarmRoutes.knownRepo(store, o, repo);
    if (!known) return { status: 400, json: { error: 'unknown repo' } };
    const kinds = ['feature', 'bugfix', 'test', 'refactor'];
    const kind = typeof body.kind === 'string' && kinds.includes(body.kind) ? body.kind : 'feature';
    const priority = Number.isInteger(body.priority) ? body.priority : 1;
    const args = ['task', '--repo', repo, '--title', title];
    if (typeof body.detail === 'string' && body.detail) args.push('--detail', body.detail);
    args.push('--kind', kind);
    args.push('--priority', String(priority));
    if (body.preview) args.push('--preview');
    return swarmRoutes.swarmResponse(swarmRoutes.runSwarm(swarmRoutes.effectiveFlintRoot(store, o), args));
  }

  // ---- skills (B2)
  if (parts[0] === 'api' && parts[1] === 'skills') {
    if (parts.length === 2) {
      if (method === 'GET') return { json: skillsRoutes.listSkills(store) };
      if (method === 'POST') {
        const body = await readJsonBody(req);
        return skillsRoutes.createSkill(store, body);
      }
      return { status: 405, json: { error: 'method not allowed' } };
    }
    // POST /api/skills/import
    if (parts.length === 3 && parts[2] === 'import' && method === 'POST') {
      const body = await readJsonBody(req);
      return skillsRoutes.importSkill(store, body);
    }
    const sid = parts[2];
    if (parts.length === 3) {
      if (method === 'GET') return skillsRoutes.getSkillDetail(store, sid);
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        return skillsRoutes.updateSkill(store, sid, body);
      }
      if (method === 'DELETE') return skillsRoutes.deleteSkill(store, sid);
      return { status: 405, json: { error: 'method not allowed' } };
    }
    // GET /api/skills/:id/file?path=REL
    if (parts.length === 4 && parts[3] === 'file' && method === 'GET') {
      return skillsRoutes.getSkillFile(store, sid, query);
    }
    return { status: 404, json: { error: 'not found' } };
  }

  // ---- projects
  if (parts[0] === 'api' && parts[1] === 'projects') {
    if (parts.length === 2) {
      if (method === 'GET') return { json: projectRoutes.listProjects(store) };
      if (method === 'POST') {
        const body = await readJsonBody(req);
        return projectRoutes.createProject(store, body);
      }
      return { status: 405, json: { error: 'method not allowed' } };
    }
    const pid = parts[2];
    if (!store.isId(pid)) return { status: 404, json: { error: 'project not found' } };

    if (parts.length === 3) {
      if (method === 'GET') return projectRoutes.getProject(store, pid);
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        return projectRoutes.updateProject(store, pid, body, connectors);
      }
      if (method === 'DELETE') return projectRoutes.deleteProject(store, pid);
      return { status: 405, json: { error: 'method not allowed' } };
    }

    if (parts.length === 4 && parts[3] === 'files' && method === 'POST') {
      const body = await readJsonBody(req);
      return projectRoutes.addProjectFile(store, pid, body);
    }
    // PUT /api/projects/:id/files/:fileId { enabled: bool } (E2)
    if (parts.length === 5 && parts[3] === 'files' && method === 'PUT') {
      const body = await readJsonBody(req);
      return projectRoutes.updateProjectFileEnabled(store, pid, parts[4], body);
    }
    if (parts.length === 5 && parts[3] === 'files' && method === 'DELETE') {
      return projectRoutes.deleteProjectFile(store, pid, parts[4]);
    }
    return { status: 404, json: { error: 'not found' } };
  }

  // ---- chats
  if (parts[0] === 'api' && parts[1] === 'chats') {
    if (parts.length === 2) {
      if (method === 'GET') {
        const filter = query.get('projectId');
        return { json: chatRoutes.listChats(store, filter, { archived: query.get('archived') === '1' }) };
      }
      if (method === 'POST') {
        const body = await readJsonBody(req);
        return chatRoutes.createChat(store, body, connectors);
      }
      return { status: 405, json: { error: 'method not allowed' } };
    }
    const cid = parts[2];
    if (!store.isId(cid)) return { status: 404, json: { error: 'chat not found' } };

    if (parts.length === 3) {
      if (method === 'GET') return chatRoutes.getChat(store, cid);
      if (method === 'PUT') {
        const body = await readJsonBody(req);
        return chatRoutes.updateChat(store, cid, body, connectors);
      }
      if (method === 'DELETE') return chatRoutes.deleteChat(store, cid);
      return { status: 405, json: { error: 'method not allowed' } };
    }
    if (parts.length === 4 && parts[3] === 'messages' && method === 'DELETE') {
      return { status: 405, json: { error: 'method not allowed' } };
    }
    if (parts.length === 5 && parts[3] === 'messages' && method === 'DELETE') {
      return chatRoutes.deleteChatMessage(store, store.dataDir, cid, parts[4]);
    }
    // GET /api/chats/:id/attachments/:attachmentId (A2) is handled by the
    // server directly (it needs to stream raw bytes, not JSON).
    return { status: 404, json: { error: 'not found' } };
  }

  return { status: 404, json: { error: 'not found' } };
}

module.exports = { routeApi };