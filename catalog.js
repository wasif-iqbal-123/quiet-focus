export const sites = {
  youtube: {
    name: "YouTube",
    hosts: ["youtube.com", "youtube-nocookie.com"],
    features: {
      home: {
        label: "Home recommendations",
        effect: "hide",
        scope: "home",
        note: "Hides the recommendation grid on the YouTube home page.",
      },
      shorts: {
        label: "Shorts shelves and links",
        effect: "hide",
        note: "Hides Shorts rows, cards, and navigation links.",
      },
      blockShorts: {
        label: "Block direct Shorts pages",
        note: "Shows a block screen if you open a Shorts address.",
      },
      subhome: {
        label: "Redirect home to subscriptions",
        note: "Sends you to your subscriptions when you open YouTube’s home page.",
      },
      autoplay: {
        label: "Turn off autoplay",
        note: "Turns off the player’s switch for starting the next video.",
      },
      comments: {
        label: "Comments",
        effect: "hide",
      },
      related: {
        label: "Related videos",
        effect: "hide",
        note: "Hides recommended videos beside or below the player.",
      },
      sidebar: {
        label: "Watch sidebar",
        effect: "hide",
        note: "Hides the entire right column, including the video suggestions and any playlist panel there.",
      },
      chat: {
        label: "Live chat",
        effect: "hide",
      },
      playlist: {
        label: "Playlist panel",
        effect: "hide",
      },
      endwall: {
        label: "End-screen video wall",
        effect: "hide",
      },
      cards: {
        label: "End-screen cards and annotations",
        effect: "hide",
      },
      mix: {
        label: "Mix playlists",
        effect: "hide",
      },
      merch: {
        label: "Merchandise and tickets",
        effect: "hide",
      },
      info: {
        label: "Video information",
        effect: "hide",
        note: "Hides the full information panel under the video, including its title and action buttons.",
      },
      buttons: {
        label: "Video action buttons",
        effect: "hide",
      },
      channel: {
        label: "Channel and subscribe row",
        effect: "hide",
      },
      description: {
        label: "Description",
        effect: "hide",
      },
      header: {
        label: "Top header",
        effect: "hide",
      },
      bell: {
        label: "Notification bell",
        effect: "hide",
      },
      explore: {
        label: "Explore and Trending",
        effect: "hide",
      },
      more: {
        label: "More from YouTube links",
        effect: "hide",
      },
      subs: {
        label: "Subscriptions navigation",
        effect: "hide",
      },
      news: {
        label: "Breaking news",
        effect: "hide",
      },
      search: {
        label: "Suggested shelves in search",
        effect: "hide",
      },
      thumb: {
        label: "Video thumbnails",
        effect: "hide",
      },
      blur: {
        label: "Blur thumbnails",
        effect: "blur",
        note: "Blurs preview images. Disable Video thumbnails if you want the blurred images to remain visible.",
      },
    },
  },
  instagram: {
    name: "Instagram",
    hosts: ["instagram.com"],
    features: {
      feed: {
        label: "Home feed",
        effect: "hide",
        scope: "home",
      },
      reels: {
        label: "Reels links",
        effect: "hide",
      },
      blockReels: {
        label: "Block direct Reels pages",
        note: "Shows a block screen when you open a Reel from a link.",
      },
      explore: {
        label: "Explore links",
        effect: "hide",
      },
      blockExplore: {
        label: "Block Explore pages",
        note: "Shows a block screen for the Explore page.",
      },
      stories: {
        label: "Stories tray",
        effect: "hide",
      },
      likes: {
        label: "Likes and comment links",
        effect: "hide",
      },
      suggested: {
        label: "Suggested accounts",
        effect: "hide",
      },
    },
  },
  facebook: {
    name: "Facebook",
    hosts: ["facebook.com"],
    features: {
      feed: {
        label: "Home feed",
        effect: "hide",
        scope: "home",
      },
      stories: {
        label: "Stories",
        effect: "hide",
      },
      reels: {
        label: "Reels",
        effect: "hide",
        note: "Hides Reels shelves, feed cards, and navigation links.",
      },
      blockReels: {
        label: "Block direct Reels pages",
        note: "Shows a block screen if you open a Facebook Reel directly.",
      },
      chat: {
        label: "Contacts sidebar",
        effect: "hide",
      },
      likes: {
        label: "Likes and comments",
        effect: "hide",
      },
      market: {
        label: "Marketplace",
        effect: "hide",
      },
      blockMarket: {
        label: "Block Marketplace pages",
        note: "Blocks Marketplace pages opened directly.",
      },
      watch: {
        label: "Watch links",
        effect: "hide",
      },
      blockWatch: {
        label: "Block Watch pages",
        note: "Blocks Watch pages opened directly.",
      },
    },
  },
  x: {
    name: "X / Twitter",
    hosts: ["x.com", "twitter.com"],
    features: {
      feed: {
        label: "Home timeline",
        effect: "hide",
        scope: "timeline",
      },
      trends: {
        label: "Trends",
        effect: "hide",
      },
      follow: {
        label: "Who to follow",
        effect: "hide",
      },
      topics: {
        label: "Topics to follow",
        effect: "hide",
      },
      media: {
        label: "Post media",
        effect: "hide",
      },
    },
  },
  linkedin: {
    name: "LinkedIn",
    hosts: ["linkedin.com"],
    features: {
      feed: {
        label: "Home feed",
        effect: "hide",
        scope: "feed",
      },
      news: {
        label: "LinkedIn News",
        effect: "hide",
      },
      chat: {
        label: "Messaging popup",
        effect: "hide",
      },
      likes: {
        label: "Reactions and comments",
        effect: "hide",
      },
    },
  },
  reddit: {
    name: "Reddit",
    hosts: ["reddit.com"],
    features: {
      feed: {
        label: "Home, Popular and All feeds",
        effect: "hide",
        scope: "redditFeed",
      },
      postsOnly: {
        label: "Allow individual posts only",
        note: "Blocks subreddit lists and feeds. Individual post pages can still open.",
      },
      communities: {
        label: "Allow posts and subreddit pages only",
        note: "Allows post and subreddit pages. Blocks Home, All, and Popular.",
      },
    },
  },
};

export function siteFor(host) {
  return Object.keys(sites).find((key) =>
    sites[key].hosts.some((base) => host === base || host.endsWith("." + base)),
  );
}
export function originsFor(site) {
  return sites[site].hosts.flatMap((host) =>
    ["https", "http"].map((scheme) => scheme + "://*." + host + "/*"),
  );
}
