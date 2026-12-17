const sameId = (a, b) => {
  if (!a || !b) return false;

  const first = a._id || a;
  const second = b._id || b;

  return String(first) === String(second);
};

const canAccessDebate = (debate, userId = null) => {
  if (!debate) return false;

  if (debate.visibility === 'public' || debate.visibility === 'anonymous') {
    return true;
  }

  if (debate.visibility === 'private' || debate.visibility === 'invite_only') {
    return sameId(debate.creator, userId);
  }

  return false;
};

const isAnonymousDebate = (debate) => debate?.visibility === 'anonymous';

module.exports = {
  canAccessDebate,
  isAnonymousDebate,
};
