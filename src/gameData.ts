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
      suggestedAnswers:
        "School rooftops, HDB rooftops, shopping malls, factories, and bus shelters.",
      climateConnection:
        "Solar panels convert sunlight into electricity without directly releasing greenhouse gases during operation. This helps reduce our reliance on non-renewable energy sources.",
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
      suggestedAnswers:
        "Soil absorbs some rainwater, while trees and plants help slow the flow of rainwater into drains.",
      climateConnection:
        "Green spaces help absorb rainwater, reduce urban heat, and provide habitats for wildlife. They can also make neighbourhoods more comfortable during hot weather.",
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
      suggestedAnswers:
        "Bring a reusable water bottle, use both sides of paper, repair or reuse items, donate usable items, and avoid taking more food than needed.",
      climateConnection:
        "Reducing and reusing waste saves materials and energy, reduces pollution, and can lower greenhouse gas emissions from manufacturing and waste disposal.",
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
      suggestedAnswers: "Take public transport, walk, cycle, or carpool.",
      climateConnection:
        "Public transport and shared journeys can reduce energy use and greenhouse gas emissions per passenger compared with travelling alone in a private car.",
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
      suggestedAnswers:
        "Order only what you can finish, store food properly, share safe surplus food, and use leftovers.",
      climateConnection:
        "Preventing food waste saves the water, energy, and land used to produce food. It can also reduce methane emissions when food waste would otherwise decompose in landfills.",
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
      suggestedAnswers:
        "NEWater, desalination, collecting rainwater, and importing water.",
      climateConnection:
        "Recycling used water and developing diverse water sources help Singapore strengthen water security, especially during dry periods.",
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
