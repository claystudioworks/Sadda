/// Live API tests - require internet access.
#[tokio::test]
async fn live_search() {
    let yt = ytmusicapi::YTMusic::new().unwrap();
    for filter in [None, Some(ytmusicapi::SearchFilter::Songs), Some(ytmusicapi::SearchFilter::Albums), Some(ytmusicapi::SearchFilter::Artists), Some(ytmusicapi::SearchFilter::Videos), Some(ytmusicapi::SearchFilter::Playlists)] {
        let results = yt.search("Oasis Wonderwall", filter, None, 10, false).await.expect("search failed");
        println!("{:?} -> {} results", filter.map(|f| format!("{f:?}")), results.len());
        assert!(!results.is_empty());
    }
}

#[tokio::test]
async fn live_suggestions() {
    let yt = ytmusicapi::YTMusic::new().unwrap();
    let sugg = yt.get_search_suggestions("faded", true).await.unwrap();
    assert!(!sugg.is_empty());
    let detailed = yt.get_search_suggestions("faded", false).await.unwrap();
    assert!(detailed[0].is_string());
}

#[tokio::test]
async fn live_album_and_song() {
    let yt = ytmusicapi::YTMusic::new().unwrap();
    // search an album, then fetch it
    let results = yt.search("Revival Eminem", Some(ytmusicapi::SearchFilter::Albums), None, 5, false).await.unwrap();
    let browse_id = results.iter()
        .find_map(|r| r.get("browseId").and_then(|b| b.as_str()))
        .expect("no album in results");
    let album = yt.get_album(browse_id).await.expect("get_album failed");
    println!("album: {}", album.get("title").unwrap());
    assert!(album.get("tracks").and_then(|t| t.as_array()).map(|a| !a.is_empty()).unwrap_or(false));

    // song metadata
    let song = yt.get_song("rj5wZqReXQE", None).await.expect("get_song failed");
    assert_eq!(song.pointer("/videoDetails/videoId"), Some(&serde_json::json!("rj5wZqReXQE")));
}

#[tokio::test]
async fn live_artist() {
    let yt = ytmusicapi::YTMusic::new().unwrap();
    let artist = yt.get_artist("UCmMUZbaYdNH0bEd1PAlAqsA").await.expect("get_artist failed"); // Oasis
    println!("artist: {}", artist.get("name").unwrap());
    assert_eq!(artist.get("name").and_then(|n| n.as_str()), Some("Oasis"));
}

#[tokio::test]
async fn live_playlist() {
    let yt = ytmusicapi::YTMusic::new().unwrap();
    let pl = yt.get_playlist("PL4fGSI1pDJn6puJdseH2Rt9sMvt9E2M4i", Some(30), false, 0).await;
    match pl {
        Ok(p) => {
            println!("playlist: {}", p.get("title").unwrap());
            assert!(p.get("tracks").and_then(|t| t.as_array()).map(|a| !a.is_empty()).unwrap_or(false));
        }
        Err(e) => println!("playlist fetch failed (may be region/private): {e}"),
    }
}

#[tokio::test]
async fn live_watch() {
    let mut yt = ytmusicapi::YTMusic::new().unwrap();
    let watch = yt.get_watch_playlist(Some("rj5wZqReXQE"), None, 25, false, false).await.expect("watch failed");
    assert!(watch.get("tracks").and_then(|t| t.as_array()).map(|a| !a.is_empty()).unwrap_or(false));
    assert!(watch.get("lyrics").is_some());
    if let Some(lyrics_id) = watch.get("lyrics").and_then(|l| l.as_str()) {
        let lyrics = yt.get_lyrics(lyrics_id, false).await.unwrap();
        println!("lyrics preview: {:?}", lyrics.as_ref().map(|l| l.get("lyrics").cloned()));
        if let Some(l) = lyrics {
            assert!(l.get("lyrics").is_some());
            assert!(l.get("hasTimestamps").is_some());
        }
    }
}

#[tokio::test]
async fn live_home() {
    let yt = ytmusicapi::YTMusic::new().unwrap();
    let home = yt.get_home(3).await.expect("home failed");
    assert!(!home.is_empty(), "empty home");
}

#[tokio::test]
async fn live_podcasts() {
    let yt = ytmusicapi::YTMusic::new().unwrap();

    // search for a podcast, then fetch its metadata + episodes
    let results = yt
        .search("TED Talks Daily", Some(ytmusicapi::SearchFilter::Podcasts), None, 5, false)
        .await
        .expect("podcast search failed");
    let Some(browse_id) = results
        .iter()
        .find_map(|r| r.get("browseId").and_then(|b| b.as_str()))
    else {
        println!("no podcast results found");
        return;
    };

    let podcast = match yt.get_podcast(browse_id, Some(20)).await {
        Ok(p) => p,
        Err(e) => {
            println!("get_podcast failed (may be region-restricted): {e}");
            return;
        }
    };
    println!("podcast: {}", podcast.get("title").unwrap());
    assert!(podcast.get("title").and_then(|t| t.as_str()).is_some());
    assert!(podcast.get("saved").is_some());
    let episodes = podcast
        .get("episodes")
        .and_then(|e| e.as_array())
        .cloned()
        .unwrap_or_default();
    assert!(!episodes.is_empty(), "no episodes parsed");
    let episode = &episodes[0];
    assert!(episode.get("videoId").is_some());
    assert!(episode.get("videoType").is_some());
    assert!(episode.get("date").is_some());

    // episode detail page incl. structured description
    if let Some(ep) = episode.get("browseId").and_then(|b| b.as_str()) {
        let detail = yt.get_episode(ep).await.expect("get_episode failed");
        assert!(detail.get("author").is_some());
        assert!(detail.get("playlistId").is_some());
        assert!(detail.get("saved").is_some());
        if let Some(desc) = detail.get("description").and_then(|d| d.as_array()) {
            for element in desc {
                // elements are {text} with optional url/seconds
                assert!(element.get("text").is_some());
            }
        }
    }

    // New Episodes auto-generated playlist (may be gated for anonymous clients)
    match yt.get_episodes_playlist("RDPN").await {
        Ok(new_episodes) => {
            assert!(new_episodes.get("title").is_some());
            assert!(new_episodes.get("episodes").is_some());
        }
        Err(e) => println!("get_episodes_playlist failed (RDPN may be gated/region-restricted): {e}"),
    }
}

#[tokio::test]
async fn live_explore_charts_moods() {
    let yt = ytmusicapi::YTMusic::new().unwrap();

    // explore page: new releases, moods & genres, trending, top songs/episodes/videos
    match yt.get_explore().await {
        Ok(explore) => {
            println!("explore sections: {}", explore.len());
            assert!(explore.len() >= 4, "expected >=4 explore sections");
            if let Some(new_releases) = explore.get("new_releases").and_then(|v| v.as_array()) {
                assert!(!new_releases.is_empty());
                for item in new_releases.iter().take(5) {
                    assert!(item.get("audioPlaylistId").is_some());
                    assert!(item.get("browseId").is_some());
                }
            }
            if let Some(moods) = explore.get("moods_and_genres").and_then(|v| v.as_array()) {
                assert!(!moods.is_empty());
                for mood in moods {
                    assert!(mood.get("title").is_some());
                    assert!(mood.get("params").is_some());
                }
            }
            if let Some(top_songs) = explore.get("top_songs") {
                // only present for premium accounts
                assert!(top_songs.get("playlist").and_then(|p| p.as_str()).is_some());
                for item in top_songs
                    .get("items")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default()
                {
                    assert!(item.get("videoId").is_some());
                    assert!(item.get("videoType").is_some());
                }
            }
            if let Some(trending) = explore.get("trending") {
                let items = trending
                    .get("items")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                assert!(!items.is_empty());
                for item in &items {
                    assert!(item.get("videoId").is_some());
                    assert!(item.get("videoType").is_some());
                }
            }
            if let Some(top_episodes) = explore.get("top_episodes").and_then(|v| v.as_array()) {
                for item in top_episodes.iter().take(3) {
                    assert!(item.get("videoId").is_some());
                    assert!(item.get("podcast").is_some());
                }
            }
        }
        Err(e) => println!("get_explore failed (may be region-restricted): {e}"),
    }

    // moods & genres → playlists of a category
    match yt.get_mood_categories().await {
        Ok(categories) => {
            assert!(!categories.is_empty());
            let first_cat = categories.values().next().cloned().unwrap_or_default();
            if let Some(first) = first_cat.as_array().and_then(|a| a.first()) {
                assert!(first.get("title").is_some());
                assert!(first.get("params").and_then(|p| p.as_str()).is_some());
                if let Some(params) = first.get("params").and_then(|p| p.as_str()) {
                    match yt.get_mood_playlists(params).await {
                        Ok(playlists) => {
                            assert!(!playlists.is_empty());
                            for pl in playlists.iter().take(5) {
                                assert!(pl.get("playlistId").is_some());
                                assert!(pl.get("title").is_some());
                            }
                        }
                        Err(e) => println!("get_mood_playlists failed: {e}"),
                    }
                }
            }
        }
        Err(e) => println!("get_mood_categories failed: {e}"),
    }

    // charts: countries + video playlists + artists
    for country in ["", "US"] {
        match yt.get_charts(country).await {
            Ok(charts) => {
                let countries = charts.get("countries").expect("countries missing");
                assert!(countries.get("selected").is_some());
                assert!(countries.get("options").is_some());
                let videos = charts
                    .get("videos")
                    .or_else(|| charts.get("daily"))
                    .or_else(|| charts.get("weekly"))
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                assert!(!videos.is_empty());
                for v in videos.iter().take(3) {
                    assert!(v.get("playlistId").is_some());
                    assert!(v.get("title").is_some());
                }
                let artists = charts.get("artists").and_then(|v| v.as_array());
                if let Some(artists) = artists {
                    assert!(!artists.is_empty());
                    for a in artists.iter().take(3) {
                        assert!(a.get("title").is_some());
                        assert!(a.get("browseId").is_some());
                    }
                } else {
                    println!("charts[{country}]: no artists section");
                }
            }
            Err(e) => println!("get_charts({country}) failed (may be region-restricted): {e}"),
        }
    }
}

#[tokio::test]
async fn live_user_channel() {
    let yt = ytmusicapi::YTMusic::new().unwrap();
    let channel_id = "UC44hbeRoCZVVMVg5z0FfIww"; // 4Tune - No Copyright Music (user with playlists/videos)

    match yt.get_channel(channel_id).await {
        Ok(channel) => {
            assert!(channel.get("title").and_then(|t| t.as_str()).is_some());
            assert!(channel.get("thumbnails").is_some());

            // playlists sub-feed via params
            if let Some(playlists) = channel.get("playlists").and_then(|p| p.as_object()) {
                println!("channel playlists browseId: {:?}", playlists.get("browseId"));
                if let Some(params) = playlists.get("params").and_then(|p| p.as_str()) {
                    match yt.get_user_playlists(channel_id, params).await {
                        Ok(list) => {
                            assert!(!list.is_empty());
                            for pl in list.iter().take(3) {
                                assert!(pl.get("playlistId").is_some());
                                assert!(pl.get("title").is_some());
                            }
                        }
                        Err(e) => println!("get_user_playlists failed: {e}"),
                    }
                }
            }
            if let Some(videos) = channel.get("videos").and_then(|v| v.as_object()) {
                if let Some(params) = videos.get("params").and_then(|p| p.as_str()) {
                    match yt.get_user_videos(channel_id, params).await {
                        Ok(list) => {
                            assert!(!list.is_empty());
                            for v in list.iter().take(3) {
                                assert!(v.get("videoId").is_some());
                            }
                        }
                        Err(e) => println!("get_user_videos failed: {e}"),
                    }
                }
            }
        }
        Err(e) => println!("get_channel failed (may be region-restricted): {e}"),
    }

    // get_user is a deprecated alias of get_channel
    match yt.get_user(channel_id).await {
        Ok(channel) => assert!(channel.get("title").and_then(|t| t.as_str()).is_some()),
        Err(e) => println!("get_user failed: {e}"),
    }
}

#[tokio::test]
async fn live_song_credits_and_timed_lyrics() {
    let mut yt = ytmusicapi::YTMusic::new().unwrap();

    // song credits via an album track's creditsBrowseId
    let results = yt
        .search("Revival Eminem", Some(ytmusicapi::SearchFilter::Albums), None, 5, false)
        .await
        .expect("album search failed");
    if let Some(browse_id) = results.iter().find_map(|r| r.get("browseId").and_then(|b| b.as_str())) {
        if let Ok(album) = yt.get_album(browse_id).await {
            if let Some(credits_id) = album
                .get("tracks")
                .and_then(|t| t.as_array())
                .and_then(|a| a.first())
                .and_then(|tr| tr.get("creditsBrowseId"))
                .and_then(|c| c.as_str())
            {
                match yt.get_song_credits(credits_id).await {
                    Ok(credits) => {
                        println!("credits sections: {:?}", credits.keys().collect::<Vec<_>>());
                        assert!(credits.get("other_sections").is_some());
                        if let Some(performed) = credits.get("performed_by") {
                            assert!(performed.get("localized_title").is_some());
                            assert!(performed.get("data").and_then(|d| d.as_array()).is_some());
                        }
                    }
                    Err(e) => println!("get_song_credits failed: {e}"),
                }
            }
        }
    }

    // timed lyrics (mobile client)
    let watch = yt
        .get_watch_playlist(Some("rj5wZqReXQE"), None, 10, false, false)
        .await
        .expect("watch failed");
    if let Some(lyrics_id) = watch.get("lyrics").and_then(|l| l.as_str()) {
        match yt.get_lyrics(lyrics_id, true).await {
            Ok(Some(lyrics)) => {
                assert!(lyrics.get("hasTimestamps").is_some());
                if lyrics.get("hasTimestamps").and_then(|h| h.as_bool()) == Some(true) {
                    let lines = lyrics.get("lyrics").and_then(|l| l.as_array()).cloned().unwrap_or_default();
                    assert!(!lines.is_empty());
                    for line in lines.iter().take(3) {
                        assert!(line.get("text").is_some());
                        assert!(line.get("start_time").is_some());
                        assert!(line.get("end_time").is_some());
                        assert!(line.get("id").is_some());
                    }
                }
            }
            Ok(None) => println!("timed lyrics: none returned"),
            Err(e) => println!("timed lyrics failed: {e}"),
        }
    }
}

#[tokio::test]
async fn live_signature_timestamp() {
    let yt = ytmusicapi::YTMusic::new().unwrap();

    let basejs = yt.get_basejs_url().await.expect("get_basejs_url failed");
    assert!(basejs.starts_with("https://music.youtube.com"));
    assert!(basejs.contains("base.js"));

    let ts = yt.get_signature_timestamp(None).await.expect("get_signature_timestamp failed");
    assert!(ts > 0);
    let ts2 = yt.get_signature_timestamp(Some(&basejs)).await.expect("cached base.js failed");
    assert!(ts2 > 0);
}
