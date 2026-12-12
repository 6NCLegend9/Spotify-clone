const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '../../..');
const ts = require(path.join(root, 'node_modules/typescript'));
const tick = () => new Promise(resolve => setImmediate(resolve));
function load(file, mocks = {}, globals = {}) {
  const context = {module:{exports:{}}, exports:{}, require:name=>mocks[name], console, AbortController, ...globals};
  context.exports = context.module.exports;
  const source = fs.readFileSync(path.join(root, file), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText, context);
  return context.module.exports;
}
async function deckCase({play, resumeContext, graph, resolveAsset, metadata = true} = {}) {
  const listeners = new Map(), events = [], failures = [], requests = [], cancelled = [], timers = new Map();
  let timerId = 0;
  const media = {currentTime:0, duration:180, paused:true, muted:true, volume:1, style:{},
    setAttribute(){}, removeAttribute(name){ if (name === 'src') delete this.src; }, remove(){}, load(){},
    addEventListener:(name, fn)=>listeners.set(name, fn), removeEventListener:name=>listeners.delete(name),
    play(){ this.paused=false; return play ? play() : Promise.resolve(); },
    pause(){ this.paused=true; },
    get currentSrc(){ return this.src; },
  };
  const states = {UNSTARTED:-1, ENDED:0, PLAYING:1, PAUSED:2, BUFFERING:3, CUED:5};
  const {createNativeMediaDeck} = load('src/components/MusicPlayer/media/nativeMediaDeck.mjs', {
    './mediaPlayerStates.mjs':{MEDIA_PLAYER_STATES:states},
    './resolveMediaAsset.mjs':{resolveMediaAsset:async(request, options)=>{
      requests.push(request);
      return resolveAsset ? resolveAsset(request, options) : {receipt:'synthetic',asset:{url:`https://example.invalid/${request.videoId}`,duration:180,expiresAt:Date.now()+300000}};
    },cancelMediaReceipt:value=>{ if (value) cancelled.push(value); }},
    './androidAudioElement.mjs':{createAndroidAudioElement:()=>null},
    './nativeAudioGraph.mjs':{createNativeAudioGraph:()=>graph ? {resume:resumeContext, configure(){}, close(){}} : null},
  }, {document:{createElement:()=>media}, setTimeout:fn=>{ timers.set(++timerId, fn); return timerId; }, clearTimeout:id=>timers.delete(id)});
  const deck = createNativeMediaDeck({host:{replaceChildren(){}},videoId:'abcdefghijk',mode:'audio',profile:'mp4-aac',autoplay:false,
    events:{onAutoplayBlocked:()=>events.push('blocked')},onFallback:value=>failures.push(value.reason)});
  await tick(); if (metadata) listeners.get('loadedmetadata')();
  return {deck, media, events, failures, listeners, requests, cancelled, timers};
}
// catalogAlternate: what the same song's catalog lookup returns for errors 100/101/150.
// mode ('youtube' | 'catalog'): run the real resolveAlternateUpload against the routes' replies instead of the stub.
function recoveryCase({catalogAlternate = null, mode = null} = {}) {
  const queue = load('src/utils/playerQueue.mjs');
  const policy = load('src/utils/youtubePlaybackError.mjs', {'./playerQueue.mjs':queue});
  const source = fs.readFileSync(path.join(root, 'src/components/MusicPlayer/YouTubePlayer.jsx'), 'utf8');
  const part = (start, end) => {
    const first = source.indexOf(start), last = source.indexOf(end, first);
    assert(first >= 0 && last > first, `Production playback function not found: ${start}`);
    return source.slice(first, last);
  };
  const intervals = new Map(), timeouts = new Map(); let timerId = 0, now = 0, playerState = 1, outputRatio = 1;
  const calls = {reloads:0, searches:0, catalogLookups:0, brokenReports:0, advances:0, manualSkips:0, stops:0, pauses:0, toasts:0};
  const player = {provider:'youtube', getCurrentTime:()=>0, getPlayerState:()=>playerState, getVideoData:()=>({video_id:context.videoRef.current.id}), playVideo(){}, unMute(){},
    loadVideoById(){ calls.reloads++; }, pauseVideo(){ calls.pauses++; }};
  const toast = ()=>{ calls.toasts++; }; toast.error = ()=>{};
  const context = {
    ...queue, ...policy, Set, console, toast,
    window:{
      setInterval(fn, ms){ intervals.set(++timerId, {fn, due:now+ms, ms}); return timerId; }, clearInterval(id){ intervals.delete(id); },
      setTimeout(fn, ms){ timeouts.set(++timerId, {fn, due:now+ms}); return timerId; }, clearTimeout(id){ timeouts.delete(id); },
    },
    fadeTimerRef:{current:null}, fadeInTimerRef:{current:null}, fadeEnabled:true, fadeSeconds:.8, MAX_SKIP_FADE_SECONDS:1, isPlaying:true,
    getActivePlayer:()=>player, applyPlaybackVolume(_player, ratio=1){ outputRatio = ratio; }, mediaLoadOptions:()=>({}), apiReady:true,
    videoRef:{current:{id:'synthetic01', queueEntryId:'occurrence-A', title:'Synthetic track'}},
    endFadeOccurrenceRef:{current:null}, MEDIA_PLAYER_STATES:{PLAYING:1}, playerVideoId:value=>value.getVideoData().video_id,
    userPausedRef:{current:false}, trackChangeUntilRef:{current:0}, isJamGuestRef:{current:false},
    failureResolveRef:{current:null}, sameIdRetryRef:{current:null}, alternateAttemptRef:{current:{identity:null}},
    playbackOwner:'guest', queueMode:'radio', queueManualEnd:false, playbackContext:null,
    asyncPlaybackLifetimeRef:{current:{}}, jamRef:{current:null}, accountStorageGeneration:()=>0,
    abortCrossfade(){}, clearActiveBufferTimers(){}, markExpectPlaying(){}, crossfadeArrivalRef:{current:null},
    setPlayerError(value){ if (value) calls.stops++; },
    playPause:value=>({type:'playPause', value}), replaceCurrentYoutubeTrack:value=>({type:'replace', value}),
    dispatch(action){
      // Replacements preserve the queue occurrence, as the production reducer does.
      if (action.type === 'replace') context.videoRef.current = {...context.videoRef.current, ...action.value};
    },
    // Catalog-only lookups (errors 100/101/150) find nothing unless a case sets catalogAlternate.
    resolveAlternateUpload:async(_track, _rejected, options={})=>{
      if (options.catalogOnly) { calls.catalogLookups++; return context.catalogAlternate || null; }
      calls.searches++; return {id:`alternate0${calls.searches}`, title:'Synthetic alternate'};
    },
    requestJson:async(url)=>{ if (url === '/api/catalog/broken') calls.brokenReports++; else throw Error(`Unexpected request ${url}`); return {}; },
    catalogAlternate:null,
    store:{getState:()=>({settings:{explicitContent:true,privateSession:false},player:{
      playbackOwner:'guest',youtubeVideo:context.videoRef.current,playbackIntentRevision:0,
      queueMode:'radio',queueManualEnd:false,playbackContext:null,
    }})}, isTrackAllowed:()=>true,
    playNextOrContinueRef:{current:async()=>{ calls.advances++; return true; }},
  };
  if (mode) Object.assign(context, {
    decodeTrackFields:load('src/utils/text.js').decodeTrackFields,
    buildYoutubeSearchUrl:load('src/utils/youtubeSearchUrl.mjs', {'./youtubeSearchPurpose.mjs':load('src/utils/youtubeSearchPurpose.mjs')}, {URLSearchParams}).buildYoutubeSearchUrl,
    // Alternates answers with its mode; every search finds a new video (in catalog mode, another song).
    requestJson:async(url)=>{
      const {pathname} = new URL(url, 'http://localhost');
      if (pathname === '/api/catalog/broken') { calls.brokenReports++; return {}; }
      if (pathname === '/api/catalog/alternates') { calls.catalogLookups++; return {tracks:[], source:mode === 'catalog' ? 'catalog' : 'off'}; }
      if (pathname !== '/api/youtube-search') throw Error(`Unexpected request ${url}`);
      calls.searches++;
      return {results:[{id:`alternate0${calls.searches}`, title:'Synthetic alternate'}], ...(mode === 'catalog' ? {source:'catalog'} : {})};
    },
  });
  context.video = context.videoRef.current;
  context.useEffect = effect => { context.fadeInEffect = effect; };
  const advance = milliseconds => {
    const until = now + milliseconds;
    for (;;) {
      const pending = [...intervals.entries()].map(([id, timer])=>({id, timer, interval:true}))
        .concat([...timeouts.entries()].map(([id, timer])=>({id, timer, interval:false})))
        .filter(({timer})=>timer.due <= until).sort((a,b)=>a.timer.due-b.timer.due)[0];
      if (!pending) break;
      now = pending.timer.due;
      if (pending.interval) pending.timer.due += pending.timer.ms;
      else timeouts.delete(pending.id);
      pending.timer.fn();
    }
    now = until;
  };
  // Exercise production callbacks rather than reproducing their branching here.
  vm.runInNewContext(part('const capturePlaybackScope =', 'const isPageHidden =')
    + part('const cancelFade = () =>', 'const emptyRecovery =')
    + part('const fadeOutThenSkip = (run) =>', 'const handleNext =')
    + part(mode ? 'const resolveAlternateUpload = async' : 'const handlePlaybackFailure = async', 'handlePlaybackFailureRef.current = handlePlaybackFailure;')
    + part('// Fade a newly-started track in from silence', 'const seekOnCurrentTrack =')
    + '\nglobalThis.fail = handlePlaybackFailure; globalThis.skip = fadeOutThenSkip;', context);
  return {context, policy, calls, intervals,
    startSkip(){ context.skip(()=>{ calls.manualSkips++; }); },
    setPlayerState(value){ playerState = value; },
    startFadeIn(){ return context.fadeInEffect(); }, advance,
    outputRatio:()=>outputRatio,
    finishFade(){ advance(1500); },
  };
}
(async()=>{
  // The actual app-generated radio URL must satisfy the actual route parser.
  // This public track reproduced one 400 during the Android live-song probe.
  const moduleUrl = file => require('node:url').pathToFileURL(path.join(root, file)).href;
  const {buildRadioDiscoveryQueries} = await import(moduleUrl('src/utils/radioSeed.mjs'));
  const {buildYoutubeSearchUrl} = await import(moduleUrl('src/utils/youtubeSearchUrl.mjs'));
  const {readSearchOptions} = await import(moduleUrl('src/utils/searchOptions.mjs'));
  const cartoon = {id:'K4DyBUG242c',title:'Cartoon, Jéja - On & On (feat. Daniel Levi) | Electronic Pop | NCS - Copyright Free Music',channel:'NoCopyrightSounds',seedQuery:'Cartoon On On NCS',genre:'Cartoon On On NCS'};
  const invalidPreviousQuery = 'Cartoon, Jéja - On & On (feat. Daniel Levi) Electronic Pop NCS - Copyright Free Music cartoon jéja similar songs';
  assert.equal(invalidPreviousQuery.length,112);
  assert.throws(()=>readSearchOptions(new URLSearchParams({q:invalidPreviousQuery,type:'video'})),/Invalid search parameters/,'API validation must still reject the old overlong query');
  const short = {id:'synthetic01',title:'Short song',artist:'Artist',seedQuery:'Short seed',genre:'Another style'};
  assert.deepEqual(buildRadioDiscoveryQueries(short),['Short song artist similar songs','Short seed similar songs','Another style similar music','artist similar artists songs'],'Short discovery queries retain their original semantics');
  for (const track of [cartoon,short,{...short,title:'A'+'🚀'.repeat(200),seedQuery:'أغنية'.repeat(80),genre:'Cafe\u0301'.repeat(80),radioSeedArtist:'演奏家'.repeat(80)}, {...short,title:'A'.repeat(200),seedQuery:'X'.repeat(120),genre:'Y'.repeat(120),radioSeedArtist:'Z'.repeat(120)}]) {
    const queries = buildRadioDiscoveryQueries(track,{limit:6});
    assert(queries.length>0&&queries.length<=6);
    assert.equal(new Set(queries.map(query=>query.toLowerCase())).size,queries.length,'Truncated radio queries remain deduplicated');
    for(const query of queries){
      assert(query.length<=100,'Every generated radio query fits the API UTF-16 boundary');
      assert(query.isWellFormed(),'Truncation must not split a Unicode surrogate pair');
      assert.equal(query.normalize('NFC'),query,'Queries normalize before applying the API length budget');
      assert(/\b(?:similar songs|similar music|similar artists songs)$/.test(query),'Truncation preserves the server radio classifier suffix and its artist diversity behavior');
      const url = new URL(buildYoutubeSearchUrl({q:query,type:'video'},'radio'),'https://heykasa.vercel.app');
      assert.equal(readSearchOptions(url.searchParams).query,query,'The production URL and parser accept each generated query');
    }
  }
  assert.deepEqual(buildRadioDiscoveryQueries({}),[]);
  const {default:playerReducer,setYoutubeVideo,playPause,restorePlayback} = load('src/redux/features/playerSlice.js', {
    '@reduxjs/toolkit':require('@reduxjs/toolkit'),
    '../../utils/text.js':load('src/utils/text.js'),
    '../../utils/playbackSnapshot.mjs':await import(moduleUrl('src/utils/playbackSnapshot.mjs')),
    '../../utils/playerQueue.mjs':await import(moduleUrl('src/utils/playerQueue.mjs')),
    '../../utils/songIdentity.mjs':await import(moduleUrl('src/utils/songIdentity.mjs')),
    '../../utils/officialMusicSearch.mjs':await import(moduleUrl('src/utils/officialMusicSearch.mjs')),
    '../../utils/radioSeed.mjs':await import(moduleUrl('src/utils/radioSeed.mjs')),
  });
  const picked = {id:'abcdefghijk',title:'Picked song',channel:'Artist'};
  const older = {id:'lmnopqrstuv',title:'Older song',channel:'Another Artist'};
  const selected = playerReducer(playerReducer(undefined,setYoutubeVideo(picked)),playPause(true));
  const adopted = playerReducer(selected,restorePlayback({owner:'guest',snapshot:{youtubeVideo:older}}));
  assert.equal(adopted.youtubeVideo,selected.youtubeVideo,'Resolving the first guest session preserves the user-selected occurrence');
  assert.equal(adopted.isPlaying,true,'The initial account check must not cancel an explicit Play tap');
  assert.equal(adopted.playbackOwner,'guest');
  const restoredGuest = playerReducer(undefined,restorePlayback({owner:'guest',snapshot:{youtubeVideo:older,isPlaying:true}}));
  assert.equal(restoredGuest.youtubeVideo.id,older.id,'An untouched startup still restores its older queue');
  assert.equal(restoredGuest.isPlaying,false,'Stored queues never start automatically');
  const alice = playerReducer(adopted,restorePlayback({owner:'account:alice',snapshot:{youtubeVideo:older}}));
  assert.equal(alice.youtubeVideo.id,older.id,'Signing in loads the account queue rather than adopting guest playback');
  const bob = playerReducer(alice,restorePlayback({owner:'account:bob',snapshot:null}));
  assert.equal(bob.youtubeVideo,null,'Switching accounts cannot keep the previous account track');
  assert.equal(playerReducer(alice,restorePlayback({owner:'guest',snapshot:null})).youtubeVideo,null,'Signing out clears personal playback');
  assert.equal(playerReducer(adopted,restorePlayback({owner:null,snapshot:null})).youtubeVideo,null,'Explicit account-data clearing still clears the guest selection');
  // What each provider error says, and the label of its YouTube link ('' hides it; undefined means "Open YouTube").
  const copy = {
    100:['This video was removed or made private.', 'Skip to the next song, or search for another version.', ''],
    101:["This video can't play inside HeyKasa.", 'Its owner only allows it on YouTube. Play it there, or skip to the next song.', 'Play on YouTube'],
    153:['YouTube could not verify this player.', 'Try opening HeyKasa in your browser, or open the video on YouTube.', undefined],
  };
  copy[150] = copy[101];
  for (const code of [100, '100', 101, '101', 150, '150', 153, '153']) {
    const recovery = recoveryCase();
    for (const attempts of [0, 2, 99]) {
      const result = recovery.policy.youtubePlaybackFailurePolicy({code, sameIdAttempts:attempts, alternateAttempts:attempts});
      assert.equal(result.action, 'fatalUI', `Provider error ${code} stops at every recovery budget`);
      assert.equal(result.error.canRetry, Number(code) === 153, `Provider error ${code} only offers a useful same-upload manual retry`);
      assert.deepEqual([result.error.message, result.error.detail, result.error.youtubeLinkLabel], copy[code], `Provider error ${code} copy and YouTube link`);
    }
    const before = {...recovery.context.videoRef.current};
    await recovery.context.fail({code});
    assert.equal(recovery.calls.stops, 1, `Provider error ${code} must stop on its first error`);
    assert.equal(recovery.calls.pauses, 1);
    assert.equal(recovery.context.userPausedRef.current, true);
    assert.deepEqual(recovery.context.videoRef.current, before, 'Terminal errors preserve the selected song and queue occurrence');
    assert.equal(recovery.calls.reloads + recovery.calls.searches + recovery.calls.advances, 0, `Provider error ${code} must not reload, search alternate uploads or consume the queue`);
    const unplayable = Number(code) !== 153;
    assert.equal(recovery.calls.catalogLookups, unplayable ? 1 : 0, `Provider error ${code} looks for the same song's other catalog videos only when the video itself is unplayable`);
    assert.equal(recovery.calls.brokenReports, unplayable ? 1 : 0, `Provider error ${code} reports the video for a YouTube-confirmed dead check only when unplayable`);
  }
  {
    // Another catalog video of the same song replaces a removed one in place; no search, no queue advance.
    const recovery = recoveryCase();
    const occurrence = recovery.context.videoRef.current.queueEntryId;
    recovery.context.catalogAlternate = {id:'catalog0002', title:'Synthetic track'};
    await recovery.context.fail({code:100});
    assert.equal(recovery.context.videoRef.current.id, 'catalog0002', 'The same song plays from its other catalog video');
    assert.equal(recovery.context.videoRef.current.queueEntryId, occurrence, 'The swap keeps the queue occurrence');
    assert.equal(recovery.calls.stops + recovery.calls.searches + recovery.calls.advances, 0, 'A catalog swap neither stops, searches nor advances');
    assert.equal(recovery.calls.catalogLookups, 1);
  }
  // The real alternate lookup. YouTube mode keeps its bounded upload search; catalog mode never searches,
  // because there a search finds other songs, so the stalled song stays selected.
  for (const mode of ['youtube', 'catalog']) for (const code of [2, 5, 999, 'stall']) {
    const recovery = recoveryCase({mode});
    const before = {...recovery.context.videoRef.current};
    for (let attempt=0; attempt<24 && recovery.calls.stops === 0; attempt++) await recovery.context.fail({code});
    const youtube = mode === 'youtube';
    assert.equal(recovery.calls.searches, youtube ? 3 : 0, `Transient error ${code} in ${mode} mode: bounded alternate budget, no search loop`);
    assert.equal(recovery.calls.catalogLookups, youtube ? 3 : 1, `Transient error ${code} in ${mode} mode asks the catalog once per alternate attempt`);
    assert.equal(recovery.calls.toasts, recovery.calls.searches, 'Only a real swap announces "Trying another upload"');
    assert.equal(recovery.calls.reloads, code === 'stall' ? 0 : youtube ? 8 : 2, 'Each attempted upload has at most two same-ID retries');
    assert.equal(recovery.calls.advances, 0, 'Exhausted recovery must not advance the queue and restart its budget');
    assert.equal(recovery.calls.stops, 1, 'Exhausted recovery must surface the failure');
    assert.equal(recovery.calls.pauses, 1);
    assert.equal(recovery.context.userPausedRef.current, true);
    assert.equal(recovery.context.videoRef.current.queueEntryId, before.queueEntryId, 'Bounded alternate recovery preserves the selected queue occurrence');
    if (!youtube) assert.deepEqual(recovery.context.videoRef.current, before, 'Catalog mode keeps the stalled song rather than swapping in another one');
  }
  {
    const recovery = recoveryCase();
    const before = {...recovery.context.videoRef.current};
    recovery.context.resolveAlternateUpload = async () => { recovery.calls.searches++; return null; };
    await recovery.context.fail({code:'stall'});
    assert.equal(recovery.calls.searches, 1, 'An exhausted upload search is attempted once');
    assert.equal(recovery.calls.stops, 1, 'No alternative must expose the failure');
    assert.equal(recovery.calls.advances, 0, 'No alternative must not silently consume the queue');
    assert.deepEqual(recovery.context.videoRef.current, before, 'An empty recovery search preserves the selected song');
  }
  for (const interruption of ['verification-error', 'embed-error', 'autoplay-error', 'pause', 'track-change', 'none']) {
    const recovery = recoveryCase(); recovery.startSkip();
    if (interruption === 'verification-error') await recovery.context.fail({code:153});
    if (interruption === 'embed-error') await recovery.context.fail({code:150});
    if (interruption === 'autoplay-error') await recovery.context.fail({kind:'autoplay'});
    if (interruption === 'pause') recovery.context.userPausedRef.current = true;
    if (interruption === 'track-change') recovery.context.videoRef.current = {id:'synthetic02', queueEntryId:'occurrence-B'};
    if (interruption.endsWith('-error')) assert.equal(recovery.intervals.size, 0, 'Terminal errors must cancel a pending skip fade');
    recovery.finishFade();
    assert.equal(recovery.calls.manualSkips, interruption === 'none' ? 1 : 0, `Delayed skip must respect ${interruption}`);
  }
  const immediateSkip = recoveryCase();
  immediateSkip.setPlayerState(3); immediateSkip.startFadeIn();
  immediateSkip.setPlayerState(1); immediateSkip.startSkip();
  immediateSkip.advance(1200);
  assert.equal(immediateSkip.calls.manualSkips, 1, 'A pending startup fade-in must not cancel an immediate manual skip');
  const startup = recoveryCase();
  startup.setPlayerState(3); startup.startFadeIn();
  startup.setPlayerState(1); startup.advance(1200);
  assert.equal(startup.outputRatio(), 1, 'An uninterrupted startup fade must still reach the selected output volume');
  const crossfaded = recoveryCase();
  const fullVolume = crossfaded.outputRatio();
  crossfaded.context.crossfadeArrivalRef.current = crossfaded.context.queueEntryIdentity(crossfaded.context.video);
  crossfaded.startFadeIn();
  assert.equal(crossfaded.outputRatio(), fullVolume, 'A song that arrived by crossfade must not be faded in from silence again');
  assert.equal(crossfaded.context.crossfadeArrivalRef.current, null, 'The crossfade arrival marker is used once');
  assert.equal(startup.calls.manualSkips, 0);
  const {shouldDeferYoutubeResume:defer,authenticatedPlaybackOwner:owns} = load('src/utils/youtubeResumePolicy.mjs');
  for(const provider of ['native','youtube',undefined]) for(const authenticated of [true,false]) {
    assert.equal(defer({hidden:false,provider,authenticated}),false);
    assert.equal(defer({hidden:true,explicitUserAction:true,provider,authenticated}),false);
    assert.equal(defer({hidden:true,provider,authenticated}),!(provider==='native' && authenticated));
  }
  assert.equal(owns({user:{id:'alice'}},'authenticated','account:alice'),true);
  for(const [session,status,owner] of [[null,'authenticated','account:alice'],[{user:{id:'alice'}},'loading','account:alice'],[{user:{id:'alice'}},'unauthenticated','account:alice'],[{user:{id:'alice'}},'authenticated','account:bob'],[{user:{id:' '}},'authenticated','account: ']]) assert.equal(owns(session,status,owner),false);
  const {publishMediaMetadata:metadata,publishMediaPlaybackState:state} = load('src/utils/mediaSessionCompatibility.mjs');
  const partial={}; metadata(partial,{title:'Track'},undefined);state(partial,true);assert.equal(partial.playbackState,'playing');
  const restricted={set metadata(value){throw new Error('unsupported')},set playbackState(value){throw new Error('unsupported')}};
  assert.doesNotThrow(()=>{metadata(restricted,{},class {});state(restricted,true);});
  assert.doesNotThrow(()=>{metadata(null,{},undefined);state(null,false);});
  for(const [types,expected] of [[['audio/webm','audio/mp4'],'auto'],[['audio/webm'],'webm-opus'],[['audio/mp4'],'mp4-aac'],[[],null]]) {
    const {supportedMediaProfile} = load('src/components/MusicPlayer/media/mediaCapabilities.mjs',{}, {document:{createElement:()=>({canPlayType:type=>types.some(prefix=>type.startsWith(prefix))?'probably':''})}});
    assert.equal(supportedMediaProfile('audio'),expected);
  }
  // Android reports unknown decoder duration as zero. The resolver's known
  // duration must still bound initial resume and later seeks.
  for (const [nativeDuration, assetDuration, expected] of [[0,180,180],[NaN,180,180],[90,180,90],[0,0,0],[0,Infinity,0]]) {
    const durationCase=await deckCase({metadata:false,resolveAsset:async request=>({receipt:'duration',asset:{url:`https://example.invalid/${request.videoId}`,duration:assetDuration,expiresAt:Date.now()+300000}})});
    durationCase.media.duration=nativeDuration;
    durationCase.deck.seekTo(12);
    durationCase.listeners.get('loadedmetadata')();
    assert.equal(durationCase.deck.getDuration(),expected,'A positive decoder duration wins; otherwise use a finite positive resolver duration');
    assert.equal(durationCase.media.currentTime,Math.min(12,Math.max(0,expected-.1)),'Unknown decoder duration must not erase a valid resume position');
    durationCase.deck.seekTo(200);
    assert.equal(durationCase.media.currentTime,Math.max(0,expected-.1),'Seeking remains bounded by known duration, or zero when all duration is unknown');
    durationCase.deck.destroy();
  }
  const durationReload=await deckCase({metadata:false});
  durationReload.media.duration=0;
  durationReload.listeners.get('loadedmetadata')();
  durationReload.deck.loadVideoById({videoId:'lmnopqrstuv',startSeconds:24});
  await tick();
  durationReload.listeners.get('loadedmetadata')();
  assert.equal(durationReload.deck.getDuration(),180);
  assert.equal(durationReload.media.currentTime,24,'Source reload preserves its requested resume when native duration remains unknown');
  assert.equal(durationReload.media.paused,false);
  durationReload.deck.destroy();
  const success=await deckCase();success.deck.playVideo();await tick();assert.equal(success.media.paused,false);success.deck.pauseVideo();assert.equal(success.media.paused,true);success.deck.destroy();
  const denied=Object.assign(new Error('gesture required'),{name:'NotAllowedError'});
  for(const options of [{play:()=>{throw denied}}, {play:()=>Promise.reject(denied)}, {graph:true,resumeContext:()=>{throw denied}}, {graph:true,resumeContext:()=>Promise.reject(denied),play:()=>{throw denied}}]) {
    const result=await deckCase(options);result.deck.playVideo();await tick();assert.deepEqual(result.events,['blocked']);assert.equal(result.media.paused,true);assert.deepEqual(result.failures,[]);result.deck.destroy();
  }
  let reject;
  const stale=await deckCase({play:()=>new Promise((_,failed)=>reject=failed)});
  stale.deck.playVideo();stale.deck.pauseVideo();reject(denied);await tick();assert.deepEqual(stale.events,[]);assert.equal(stale.media.paused,true);stale.deck.destroy();
  const broken=await deckCase({play:()=>{throw new Error('decode failed')}});broken.deck.playVideo();await tick();assert.deepEqual(broken.failures,['native_playback_failed']);broken.deck.destroy();
  const cued=await deckCase();
  const staleRenew=[...cued.timers.values()][0];
  cued.deck.cueVideoById({videoId:'lmnopqrstuv',startSeconds:12});
  assert.equal(cued.media.currentSrc,undefined,'Cueing another track must detach the old source');
  assert.equal(cued.deck.getDuration(),0,'Old track metadata must not describe the cued track');
  assert.equal(cued.timers.size,0,'Idle decks must not renew an abandoned source');
  staleRenew(); await tick();
  assert.equal(cued.requests.length,1,'A queued old renewal must not extract the cued track');
  cued.deck.playVideo(); cued.deck.playVideo(); await tick();
  assert.equal(cued.requests.length,2,'Play must resolve a cue-only track exactly once');
  assert.equal(cued.requests[1].videoId,'lmnopqrstuv');
  cued.listeners.get('loadedmetadata')(); await tick();
  assert.equal(cued.media.currentTime,12);
  assert.equal(cued.media.paused,false);
  cued.deck.destroy();
  cued.deck.playVideo(); await tick();
  assert.equal(cued.requests.length,2,'A disposed deck must not start another extraction');
  let completeOld;
  const pending=await deckCase({metadata:false,resolveAsset:()=>new Promise(resolve=>{ completeOld=resolve; })});
  pending.deck.cueVideoById('lmnopqrstuv');
  completeOld({receipt:'abandoned',asset:{url:'https://example.invalid/old',duration:180,expiresAt:Date.now()+300000}}); await tick();
  assert.equal(pending.media.currentSrc,undefined,'A late old response must not attach audio to the new track');
  assert(pending.cancelled.includes('abandoned'),'Late abandoned receipts must be released');
  assert.equal(pending.timers.size,0);
  pending.deck.destroy();
  console.log('PASS: early Play intent survives guest initialization, stored queues remain paused and account changes remain isolated; API-valid radio query boundaries, bounded error recovery, skip/startup fades, authenticated background policy, media keys, Opus/AAC capability selection, native play/pause, late rejection, decoding failure, cue-only playback, stale renewal and resolver isolation');
})().catch(error=>{console.error(error);process.exitCode=1});
