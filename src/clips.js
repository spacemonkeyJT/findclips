// @ts-check

import { apiCall, getSiteUrl, getStoredObject, root, setStoredObject } from "./utils.js";

/** @type {number | undefined} */
let delayTimer;

/** @type {Clip[]} */
let clips = [];

/**
 * @typedef {{
 *   id: string;
 *   login: string;
 *   display_name: string;
 *   broadcaster_type: string;
 *   description: string;
 *   profile_image_url: string;
 *   offline_image_url: string;
 *   created_at: string;
 * }} User
 */

/**
 * @typedef {{
 *   id: string,
 *   url: string,
 *   embed_url: string,
 *   broadcaster_id: string,
 *   broadcaster_name: string,
 *   creator_id: string,
 *   creator_name: string,
 *   video_id: string,
 *   game_id: string,
 *   language: string,
 *   title: string,
 *   view_count: number,
 *   created_at: string,
 *   thumbnail_url: string,
 *   duration: number,
 *   vod_offset: any
 * }} Clip
 */

/**
 * Search the available clips based on the search criteria.
 */
function searchClips() {
  const searchBox = /** @type {HTMLInputElement | undefined} */ (document.getElementsByClassName('searchbox')[0]);
  if (searchBox) {
    const searchText = searchBox.value.trim().toLowerCase();
    const clipsPanel = document.getElementsByClassName('clipspanel')[0];
    if (clipsPanel) {
      if (searchText) {
        console.log(`searchClips: ${searchText}`);
        /** @type {Clip[]} */
        const filteredClips = [];
        if (searchText) {
          for (const clip of clips) {
            if (clip.title.toLowerCase().indexOf(searchText) !== -1) {
              filteredClips.push(clip);
            }
          }
        }

        clipsPanel.innerHTML = filteredClips.map(clip => `
          <div class="clip">
            <a target="_blank" rel="noreferrer" href="${clip.url}" class="thumbnail">
              <img src="${clip.thumbnail_url}" alt="thumbnail" />
            </a>
            <div class="title">${clip.title}</div>
            <div class="creator">Clipped by ${clip.creator_name}</div>
          </div>`).join('\n');
      } else {
        clipsPanel.innerHTML = '';
      }
    }
  }
}

/**
 * Gets the current clips cached in local storage for the specified streamer.
 * @param {string} username
 */
function loadClipsFromCache(username) {
  clips = getStoredObject(`clips_${username}`) ?? [];
  console.log(`Loaded ${clips.length} clips from cache`);
}

/**
 * Caches the clip data in local storage.
 * @param {string} username The streamer username.
 */
function updateCache(username) {
  console.log(`Updating cache with ${clips.length} clips`);
  setStoredObject(`clips_${username}`, clips);
}

/**
 * Loads clips from the Twitch API.
 * @param {User} user The user to load clips for.
 * @param {string} token The API token.
 */
async function loadClipsFromAPI(user, token) {
  console.log('loadClipsFromAPI');

  // Twitch stops returning results after roughly 1000 clips for a single query,
  // so fetch the clips in date windows (one month each) and merge the results.
  const start = Math.max(new Date(user.created_at).getTime() || 0, CLIPS_LAUNCH_DATE);
  const end = Date.now();

  /** @type {[number, number][]} */
  const windows = [];
  for (let from = start; from < end;) {
    const next = new Date(from);
    next.setUTCMonth(next.getUTCMonth() + 1);
    const to = Math.min(next.getTime(), end);
    windows.push([from, to]);
    from = to;
  }

  /** @type {Map<string, Clip>} */
  const clipsById = new Map();

  // Run a few windows at a time to stay well inside the API rate limit
  let index = 0;
  async function worker() {
    while (index < windows.length) {
      const [from, to] = windows[index++];
      for (const clip of await loadClipsInWindow(user.id, token, from, to)) {
        clipsById.set(clip.id, clip);
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENT_REQUESTS }, worker));

  clips = [...clipsById.values()];
  console.log(`Loaded ${clips.length} clips from the API`);
  updateCache(user.login);
  showSearchBox();
}

/** Twitch clips launched in May 2016, so there are no clips before then. */
const CLIPS_LAUNCH_DATE = Date.UTC(2016, 4, 1);

const CONCURRENT_REQUESTS = 4;

/** If a window returns this many clips it may have hit the cap, so it gets split. */
const WINDOW_SPLIT_THRESHOLD = 900;

/** Windows are not split below this length. */
const MIN_WINDOW_MS = 60 * 60 * 1000;

/**
 * Loads all the clips created in a time window, splitting the window in half
 * when it may contain more clips than Twitch returns for one query.
 * @param {string} userId The broadcaster ID.
 * @param {string} token The API token.
 * @param {number} from Start of the window (ms since epoch).
 * @param {number} to End of the window (ms since epoch).
 * @returns {Promise<Clip[]>}
 */
async function loadClipsInWindow(userId, token, from, to) {
  const startedAt = new Date(from).toISOString();
  const endedAt = new Date(to).toISOString();
  const baseUrl = `https://api.twitch.tv/helix/clips?broadcaster_id=${userId}&first=100&started_at=${startedAt}&ended_at=${endedAt}`;
  let url = baseUrl;

  /** @type {Clip[]} */
  const windowClips = [];

  while (true) {
    const result = await apiCall(url, token);
    windowClips.push(...result.data);
    const cursor = result.pagination?.cursor;
    if (!cursor || result.data.length === 0) {
      break;
    }
    url = `${baseUrl}&after=${cursor}`;
  }

  if (windowClips.length >= WINDOW_SPLIT_THRESHOLD && to - from > MIN_WINDOW_MS) {
    const middle = Math.floor((from + to) / 2);
    const [first, second] = await Promise.all([
      loadClipsInWindow(userId, token, from, middle),
      loadClipsInWindow(userId, token, middle, to),
    ]);
    return [...first, ...second];
  }

  return windowClips;
}

function showSearchBox() {
  const loading = /** @type {HTMLDivElement | undefined} */ (document.getElementsByClassName('loading')[0]);
  if (loading) {
    loading.style.display = 'none';
    const searchBox = /** @type {HTMLInputElement | undefined} */ (document.getElementsByClassName('searchbox')[0]);
    if (searchBox) {
      searchBox.style.display = 'block';
    }
  }
}

/**
 * Adds a user to the recent user list
 * @param {User} user The user to add
 */
function addRecentUser(user) {
  /** @type {User[]} */
  let users = getStoredObject('recent_users') ?? [];
  users = users.filter(r => r.id !== user.id);
  users.push(user);
  setStoredObject('recent_users', users);
}

/**
 * Render the clips page.
 * @param {string} username The streamer username.
 * @param {string} token The API token.
 */
export async function renderUserClips(username, token) {
  console.log('showUserClips');

  document.title = `${username} - Find Twitch Clips`;

  // Load the selected user info
  const { data } = await apiCall(`https://api.twitch.tv/helix/users?login=${username}`, token);

  /** @type {User} */
  const user = data[0];

  addRecentUser(user);

  if (!user) {
    root.innerHTML = `
      <div class="error">No such user: ${username}</div>
      <a class="backbutton" href="${getSiteUrl()}">
        <img src="images/back.png" />
      </a>`;
    return;
  }

  root.innerHTML = `
    <div class="clips">
      <div class="navbar">
        <a target="_blank" rel="noreferrer" href="https://twitch.tv/${user.login}">
          <img class="userlogo" src="${user.profile_image_url}" alt="${user.display_name}" />
        </a>
        <span class="userdesc">Finding clips for <b>${user.display_name}</b></span>
        <div class="loading">Loading...</div>
        <input class="searchbox" type="text" placeholder="Enter search term" style="display: none" />
      </div>
      <a class="backbutton" href="${getSiteUrl()}">
        <img src="images/back.png" />
      </a>
      <div class="clipspanel"></div>
    </div>`;

  const searchBox = /** @type {HTMLInputElement | undefined} */ (document.getElementsByClassName('searchbox')[0]);
  if (searchBox) {
    searchBox.onkeyup = function(e) {
      if (delayTimer) {
        clearTimeout(delayTimer);
      }
      delayTimer = setTimeout(searchClips, 1000);
    }
  }

  loadClipsFromCache(username);

  if (clips.length > 0) {
    showSearchBox();
  }

  await loadClipsFromAPI(user, token);
  showSearchBox();
  searchClips();
}
