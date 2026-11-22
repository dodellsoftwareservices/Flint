/* ============================================================
   Flint Chat — bootstrap / entry point
   ============================================================ */
import { state } from './state.js';
import { $ } from './util.js';
import { refreshModels, updateModelLabel, setupModelPicker } from './models.js';
import { setupModeSwitch, setModeInitial } from './mode.js';
import { setupExclusiveViews } from './exclusive.js';
import { setupComposer } from './composer.js';
import { setupAttachments } from './attachments.js';
import { setupSidebarButtons, setupChatTitleRename, loadProjects, loadChats, updateHeader, setupSidebarCollapse } from './sidebar.js';
import { loadSettings, setupSettings } from './settings.js';
import { setupProjectView } from './projects.js';
import { setupSwarmUI, loadSwarmRepos } from './swarm.js';
import { setupContextPopover, updateStackDot } from './context.js';
import { renderMessages } from './chat.js';
import { setupParams, onModelChanged } from './params.js';
import { setupPalette } from './palette.js';
import { setupShortcuts, setupShortcutsSheet } from './shortcuts.js';
import { setupCompare } from './compare.js';
import { setupDialogs } from './dialog.js';
import { onModelsChanged } from './models.js';
import { setupArtifacts, openArtifactByIndex } from './artifacts.js';
import { setupVoice } from './voice.js';
import { setupTitleSync } from './title.js';
import { setupNativeMenu } from './native.js';

async function init() {
  setupExclusiveViews();
  setupDialogs();
  setupModeSwitch();
  setModeInitial();
  setupModelPicker();
  setupComposer();
  setupSettings();
  setupSidebarButtons();
  setupChatTitleRename();
  setupSwarmUI();
  setupProjectView();
  setupAttachments();
  setupContextPopover();
  setupParams();
  setupPalette();
  setupShortcuts();
  setupShortcutsSheet();
  setupCompare();
  setupSidebarCollapse();
  setupArtifacts();
  setupVoice();
  setupTitleSync();
  setupNativeMenu();

  // dialog helpers for sidebar project menus (avoids a module cycle)
  window.__flintDialogHelpers = () => import('./dialog.js').then((m) => ({
    promptDialog: m.promptDialog,
    confirmDialog: m.confirmDialog
  }));
  // artifacts need the current chat id for the version registry
  window.__flintCurrentChatId = () => (state.currentChat && state.currentChat.id) || null;

  // params availability depends on the model list; refresh on model changes
  onModelsChanged(() => onModelChanged());

  await Promise.all([
    loadSettings(),
    refreshModels(false),
    loadProjects(),
    loadChats(null),
    loadSwarmRepos()
  ]);

  // after settings: update empty-state model
  state.currentModel = state.settings.defaultModel;
  updateModelLabel();
  updateStackDot();
  onModelChanged();
  if (state.currentChat === null) {
    renderMessages();
    updateHeader();
  }

  // end-to-end test hook (A8 + D1/D2)
  window.FlintTest = {
    attachFiles(files) {
      return import('./attachments.js').then((m) => m.attachFiles(files));
    },
    openSkillsPage() {
      return import('./skills.js').then((m) => m.openSkillsPage());
    },
    openConnectorsPage() {
      return import('./connectors.js').then((m) => m.openConnectorsPage());
    },
    openProjectPage(projectId) {
      return import('./sidebar.js').then((m) => m.openProjectPage(projectId));
    },
    openPalette() {
      return import('./palette.js').then((m) => m.openPalette());
    },
    openCompare() {
      return import('./compare.js').then((m) => m.openCompareView());
    },
    openUsagePage() {
      return import('./usage.js').then((m) => m.openUsagePage());
    },
    openSettingsPage(section) {
      return import('./settingsPage.js').then((m) => m.openSettingsPage(section || undefined));
    },
    openArtifact(index) {
      return import('./artifacts.js').then((m) => m.openArtifactByIndex(Number(index)));
    },
    setTheme(name) {
      return import('./theme.js').then((m) => m.setTheme(name));
    },
    state() {
      return {
        mode: $('mode-chat').classList.contains('active') ? 'chat' : 'swarm',
        chatId: state.currentChat ? state.currentChat.id : null,
        model: state.currentModel || state.settings.defaultModel,
        pendingAttachments: window.__flintPendingAttachments || 0,
        streaming: state.isStreaming
      };
    }
  };
}

function bindToastClose() {
  // toasts now manage their own close buttons + auto-dismiss in util.js
}

document.addEventListener('DOMContentLoaded', init);
