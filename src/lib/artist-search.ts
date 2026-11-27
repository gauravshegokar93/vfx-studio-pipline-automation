type NamedArtist = {
  fullName?: string;
  FullName?: string;
  artistName?: string;
  assignedArtistName?: string;
  roleName?: string;
  RoleName?: string;
  departmentName?: string;
  DepartmentName?: string;
};

const artistName = (artist: NamedArtist) =>
  (artist.fullName || artist.FullName || artist.artistName || artist.assignedArtistName || '').trim();

/** Search and sort a copy of the full list, leaving assignment data untouched. */
export function searchArtists<T extends NamedArtist>(artists: readonly T[], query = ''): T[] {
  const normalizedQuery = query.trim().toLowerCase();
  return [...artists]
    .sort((a, b) => artistName(a).localeCompare(artistName(b), 'en', { sensitivity: 'base' }))
    .filter(artist => {
      if (!normalizedQuery) return true;
      const name = artistName(artist).toLowerCase();
      const role = (artist.roleName || artist.RoleName || '').toLowerCase();
      const dept = (artist.departmentName || artist.DepartmentName || '').toLowerCase();
      return name.includes(normalizedQuery) || role.includes(normalizedQuery) || dept.includes(normalizedQuery);
    });
}
