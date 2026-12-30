// Semantic landmarks survive many class and custom-element changes.
// Headings are matched within a named type of content region by the page script.
const region = (label) =>
  [
    "section",
    "[role='region']",
    "aside",
    "[role='complementary']",
    "[data-section]",
  ].map(
    (selector) => selector + "[aria-label=" + JSON.stringify(label) + " i]",
  );
const repair = (selectors, headings = [], page) => ({
  selectors,
  headings,
  page,
});

export const repairs = {
  youtube: {
    home: repair(
      [...region("Home feed"), ...region("Recommended videos")],
      ["recommended", "recommended for you"],
    ),
    shorts: repair(
      [
        ...region("Shorts"),
        "[data-testid='shorts-shelf']",
        "[aria-label='Shorts' i][role='list']",
        "section:has(> h2 a[href^='/shorts'])",
        "article:has(> a[href^='/shorts/'])",
      ],
      ["shorts", "youtube shorts"],
      "shortsShelves",
    ),
    related: repair(
      [
        ...region("Related videos"),
        ...region("Up next"),
        ...region("Suggested videos"),
      ],
      ["related videos", "up next", "suggested videos", "recommended videos"],
      "watch",
    ),
    comments: repair(
      [
        ...region("Comments"),
        "[data-testid='comments-section']",
        "[id='comments-section']",
      ],
      ["comments", "video comments"],
      "watch",
    ),
    chat: repair(
      [
        ...region("Live chat"),
        "[data-testid='live-chat']",
        "iframe[title='Live chat' i]",
      ],
      ["live chat", "chat replay"],
      "watch",
    ),
    playlist: repair(
      [...region("Playlist"), "[data-testid='playlist-panel']"],
      ["playlist"],
      "watch",
    ),
    news: repair(region("Breaking news"), ["breaking news"]),
  },
  instagram: {
    feed: repair([...region("Home feed"), "[role='feed']"], ["home feed"]),
    reels: repair(["nav a[aria-label='Reels' i]", "nav a[href^='/reels/']"]),
    explore: repair(["nav a[aria-label='Explore' i]"]),
    stories: repair(
      [...region("Stories"), "[role='list'][aria-label='Stories' i]"],
      ["stories"],
    ),
    suggested: repair(
      [...region("Suggested for you"), ...region("Suggested accounts")],
      ["suggested for you", "suggested accounts"],
      "home",
    ),
  },
  facebook: {
    feed: repair(
      [...region("Feed"), ...region("News Feed"), ...region("Home feed")],
      ["news feed", "home feed"],
    ),
    stories: repair(region("Stories"), ["stories"]),
    reels: repair(
      [
        ...region("Reels"),
        ...region("Reels and short videos"),
        "nav a[aria-label='Reels' i]",
        "[role='navigation'] a[href^='/reel']",
        "[role='tab'][aria-label='Reels' i]",
      ],
      ["reels", "reels and short videos"],
    ),
    chat: repair([...region("Contacts"), ...region("Chat")], ["contacts"]),
    market: repair(["nav a[aria-label='Marketplace' i]"]),
    watch: repair(["nav a[aria-label='Watch' i]"]),
  },
  x: {
    feed: repair(
      [...region("Home timeline"), "section[aria-label^='Timeline: Home' i]"],
      ["home timeline"],
    ),
    trends: repair(
      [...region("Trending"), ...region("What's happening")],
      ["trending", "what's happening"],
    ),
    follow: repair(region("Who to follow"), ["who to follow"]),
    topics: repair(region("Topics to follow"), ["topics to follow"]),
  },
  linkedin: {
    feed: repair(
      [
        ...region("Feed"),
        ...region("Home feed"),
        ...region("Main Feed"),
        ...region("Feed Updates"),
        "[data-testid='mainFeed' i]",
        "[componentkey*='mainFeed' i]",
        "[sduiid*='mainFeed' i]",
        "section:has([componentkey*='mainFeed' i])",
        "main[aria-label*='Feed' i]",
        "[role='feed']",
      ],
      ["home feed", "feed updates", "main feed"],
      "feed",
    ),
    news: repair(
      [
        ...region("LinkedIn News"),
        ...region("Trending Now"),
        ...region("Top stories"),
        "[aria-label*='LinkedIn News' i]",
        "[aria-label*='Trending Now' i]",
        "[aria-label*='Top stories' i]",
        "[componentkey*='newsmodule' i]",
        "[componentkey*='storyline' i]",
        "aside:has(a[href*='/news/'])",
        "[role='complementary']:has(a[href*='/news/'])",
      ],
      [
        "linkedin news",
        "trending now",
        "top stories",
        "today's news and views",
      ],
    ),
    chat: repair([...region("Messaging"), "[data-testid='messaging-overlay']"]),
  },
  reddit: {
    feed: repair(
      [
        ...region("Post feed"),
        ...region("Home feed"),
        "[role='feed']",
        "[data-testid='feed-container']",
      ],
      ["home feed", "popular posts", "all posts"],
    ),
  },
};
