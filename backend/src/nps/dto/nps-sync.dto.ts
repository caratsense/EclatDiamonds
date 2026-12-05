import { IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * The two links she pastes.
 *
 * Deliberately only `IsString` here: a Google Sheets URL is not a shape
 * class-validator's `IsUrl` describes well (it would pass a Google Doc and a
 * form just as happily), and refusing it at the DTO would give her
 * "responsesUrl must be a URL" — true, unhelpful, and identical for the three
 * different mistakes she is most likely to make. `requireSheetUrl` does the
 * real check and says which of those three it was.
 *
 * The length cap is the only thing worth refusing this early: a Sheets URL is
 * ~120 characters, and anything near this ceiling is a paste accident rather
 * than a link.
 */
export class NpsSyncConnectDto {
  @IsString()
  @MaxLength(2_000)
  responsesUrl!: string;

  /**
   * Optional, because in her workbook both tabs live in ONE sheet — so leaving
   * this empty means "the same workbook", not "do not sync follow-ups".
   */
  @IsOptional()
  @IsString()
  @MaxLength(2_000)
  followupsUrl?: string;
}
