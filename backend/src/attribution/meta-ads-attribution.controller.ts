import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

import { Roles } from '../auth/roles.decorator';
import { AuthUser, CurrentUser } from '../common/auth-user';
import { RateLimit } from '../common/rate-limit';
import { StoreHeader } from '../common/store-header.decorator';
import { AdEnquiryCountsService } from './ad-enquiry-counts.service';
import { AdvertDetailService } from './advert-detail.service';
import { MetaAdsInsightsService } from './meta-ads-insights.service';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export class MetaAdsSyncDto {
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  integrationId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(100)
  adAccountAssetId!: string;

  @Matches(ISO_DATE)
  dateFrom!: string;

  @Matches(ISO_DATE)
  dateTo!: string;
}

export class MetaAdsPerformanceDto extends MetaAdsSyncDto {
  @IsOptional()
  @IsIn(['first_touch', 'last_touch'])
  model?: 'first_touch' | 'last_touch';
}

export class AdEnquiryCountsDto {
  @IsOptional() @IsString() @Length(1, 40) storeId?: string;

  /** `@Type` is required: a query parameter arrives as a string and `@IsInt()` rejects "90". */
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(365) days?: number;
}

export class AdvertDetailDto extends AdEnquiryCountsDto {
  /**
   * The exact window the ranking answered with, echoed back.
   *
   * Optional, and the panel still answers without it — but the ranking's window
   * is rolling, so recomputing it from `days` a minute later counts over a
   * narrower one, and a panel showing 39 arrivals under a row saying 40 reads
   * as a counting bug rather than as the clock moving. `pinnedWindow` bounds
   * anything implausible back to the rolling window.
   */
  @IsOptional() @IsISO8601() since?: string;
}

/** Measured Meta spend and ROAS. No route accepts a token or account id. */
@Controller('attribution/meta-ads')
export class MetaAdsAttributionController {
  constructor(
    private readonly insights: MetaAdsInsightsService,
    private readonly enquiryCounts: AdEnquiryCountsService,
    private readonly advertDetail: AdvertDetailService,
  ) {}

  /** Queueing can consume a provider rate limit, so only head office may do it. */
  @Roles('head_office')
  @RateLimit('integration')
  @Post('sync')
  sync(@CurrentUser() user: AuthUser, @Body() dto: MetaAdsSyncDto) {
    return this.insights.schedule(user, dto);
  }

  /** Commercially sensitive, tenant/store-scoped performance view. */
  @Roles('store_manager')
  @Get('performance')
  performance(@CurrentUser() user: AuthUser, @Query() query: MetaAdsPerformanceDto) {
    return this.insights.performance(user, query);
  }

  /**
   * Which advert brought the most enquiries (client, 28 Nov). Counted from our
   * own threads, so it needs no Meta connection and no ad account — a tenant
   * whose token has expired still gets the counts, named by advert id.
   *
   * Branch from the store switcher unless the caller named one, as every other
   * reporting screen reads it.
   */
  @Roles('store_manager')
  @Get('enquiries')
  enquiries(
    @CurrentUser() user: AuthUser,
    @Query() query: AdEnquiryCountsDto,
    @StoreHeader() store?: string,
  ) {
    return this.enquiryCounts.report(user, { ...query, storeId: query.storeId ?? store });
  }

  /**
   * One advert out of that ranking, opened up: which creative it was, which
   * Meta surface the people tapped it on, and when the first and last of them
   * arrived.
   *
   * Lazy on purpose — the per-advert COUNTS already ship with `enquiries` and
   * are NOT answered here, so this route exists for the creative, which means
   * reading one message per thread and would make every load of the ranking pay
   * for a question nobody has asked yet.
   *
   * Same gate, same branch rule, same window as the ranking. No spend and no
   * video metric: both need an explicit ad account and an account-local
   * calendar window, and this window is rolling.
   *
   * RATE LIMITED LIKE `sync`, and for the same reason: `adId` is a path
   * parameter and an advert that has enquiries costs one Meta Graph lookup on a
   * cache miss, so a loop over invented ids could consume the tenant's provider
   * rate limit and leave every campaign name on the screen reading "Not named
   * by Meta". `AdvertDetailService` resolves Meta only after the branch guard
   * and only for an advert with rows; the bucket is the second lock on the
   * same door.
   */
  @Roles('store_manager')
  @RateLimit('integration')
  @Get('enquiries/adverts/:adId')
  advert(
    @CurrentUser() user: AuthUser,
    @Param('adId') adId: string,
    @Query() query: AdvertDetailDto,
    @StoreHeader() store?: string,
  ) {
    return this.advertDetail.detail(user, adId, {
      ...query,
      storeId: query.storeId ?? store,
    });
  }
}
