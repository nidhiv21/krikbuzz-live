// Invented teams and players. Surnames are unique across both squads, so a name in AI text maps to one player.
const p = (name, role, bat, bowl = 0) => ({ name, role, bat, bowl });

export const TEAMS = [
  {
    name: 'Bengaluru Banyans', short: 'BLR',
    players: [
      p('Aarav Hegde', 'batter', 0.82), p('Rohan Kulkarni', 'batter', 0.8), p('Dev Shenoy', 'batter', 0.9),
      p('Ishaan Bhat', 'keeper', 0.78), p('Kabir Menon', 'allrounder', 0.72, 0.6), p('Vihaan Gowda', 'allrounder', 0.62, 0.68),
      p('Neil Fernandes', 'allrounder', 0.5, 0.7), p('Arjun Pai', 'bowler', 0.3, 0.8), p('Zaid Qureshi', 'bowler', 0.22, 0.86),
      p('Manav Rao', 'bowler', 0.16, 0.78), p('Tejas Naik', 'bowler', 0.1, 0.9),
    ],
  },
  {
    name: 'Mumbai Monsoons', short: 'MUM',
    players: [
      p('Yash Deshmukh', 'batter', 0.86), p('Samar Kapoor', 'batter', 0.78), p('Aditya Joshi', 'batter', 0.84),
      p('Farhan Sheikh', 'batter', 0.8), p('Nikhil Tambe', 'keeper', 0.74), p('Reyansh Patil', 'allrounder', 0.68, 0.66),
      p('Jai Malhotra', 'allrounder', 0.55, 0.7), p('Karan Bedi', 'bowler', 0.32, 0.78), p('Omkar Sawant', 'bowler', 0.2, 0.84),
      p('Veer Chauhan', 'bowler', 0.14, 0.88), p('Imran Lakhani', 'bowler', 0.1, 0.8),
    ],
  },
];
