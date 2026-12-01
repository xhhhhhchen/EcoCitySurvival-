export const gameData = {
  R: [
    "Water",
    "Food",
    "Greenery",
    "Energy",
    "Building Materials",
    "Reusable Materials",
    "Eco Coins",
  ],
  ICON: ["💧", "🥕", "🌿", "⚡", "🧱", "♻️", "🪙"],
  phases: {
    haze1: ["🌫 Haze · Round 1", "Explore mystery cards. No trading."],
    clear1: ["☀ Clear Sky · Round 1", "View every city’s cards and trade resources."],
    haze2: ["🌫 Haze · Round 2", "Explore mystery cards. No trading."],
    final: ["🚨 Final Crisis", "Check resources and teams’ explanations. Final trades are open."],
  },
  projects: [
    {
      id: "D01",
      name: "Solar Power Upgrade",
      cost: { "Eco Coins": 2 },
      reward: { Energy: 2 },
      collaborationBonus: "Gain 1 additional Energy card.",
      bonus: { type: "resource", resource: "Energy", amount: 1 },
      task:
        "Collaborate with the Energy Crisis Team and name five places where solar panels can be installed. Energy crisis team members may collaborate with members from any group.",
     
    },
    {
      id: "D02",
      name: "Greener Neighbourhood",
      cost: { Water: 2, "Eco Coins": 1 },
      reward: { Greenery: 3 },
      collaborationBonus: "Gain 1 random resource card.",
      bonus: { type: "randomResource" },
      task:
        "Find one member from the Urbanization Crisis Team and explain how green spaces help absorb rainwater. Urbanization crisis team members may collaborate with members from any other group.",
  
    },
    {
      id: "D03",
      name: "Zero-Waste Centre",
      cost: { "Reusable Materials": 2 },
      reward: { "Eco Coins": 2, "Reusable Materials": 1 },
      collaborationBonus:
        "Gain 1 random resource card the next time the team completes an Explore challenge successfully.",
      bonus: { type: "nextExploreRandom" },
      task:
        "Work with a member of the Waste Management Crisis Team to identify three ways to reduce waste at school.",

    },
    {
      id: "D04",
      name: "Better Public Transport",
      cost: { "Eco Coins": 2, "Building Materials": 1 },
      reward: { Energy: 2 },
      collaborationBonus:
        "During the next Clear Sky phase, make a non-refusable 1-for-1 resource trade with another team.",
      bonus: { type: "forcedTradeNextClear" },
      task:
        "Work with a member of the Transport Crisis Team to name three ways students can travel to school more sustainably.",

    },
    {
      id: "D05",
      name: "Food Rescue Programme",
      cost: { Energy: 1, "Eco Coins": 1 },
      reward: { Food: 2 },
      collaborationBonus: "Gain 1 additional Food card.",
      bonus: { type: "resource", resource: "Food", amount: 1 },
      task:
        "Work with a member of the Waste Management Crisis Team to name two ways to prevent food waste.",

    },
    {
      id: "D06",
      name: "Smart Water Recycling System",
      cost: { "Eco Coins": 2, Energy: 1 },
      reward: { Water: 3 },
      collaborationBonus: "Gain 1 additional Water card.",
      bonus: { type: "resource", resource: "Water", amount: 1 },
      task:
        "Collaborate with the Water Crisis Team to name two ways Singapore can ensure a reliable water supply.",
    },
  ],
  projectOffersByCity: [
    ["D01", "D02"],
    ["D06", "D02"],
    ["D02", "D06"],
    ["D03", "D05"],
    ["D04", "D01"],
  ],
  canvaCrises: [
    ["The City That Is Toooo Hot", { Greenery: 3, Energy: 4 }],
    ["The City Running Out of Water", { Water: 3, Food: 4 }],
    ["Flood-Prone City", { Greenery: 3, "Building Materials": 4 }],
    ["Waste City", { "Reusable Materials": 3, "Eco Coins": 4 }],
    ["The City Stuck in Traffic", { "Eco Coins": 3, "Building Materials": 4 }],
  ],
} as const;
