-- Change only the Content Haus advertising/chat contact; platform links and tracking stay the same.
INSERT INTO business_unit_setting (tenant_id,business_unit_id,key,value)
SELECT bu.tenant_id,bu.id,'chat.whatsapp',to_jsonb('+2349169630009'::text)
  FROM business_unit bu
 WHERE bu.unit_type='content_studio' AND EXISTS
 (SELECT 1 FROM bookable_service s WHERE s.business_unit_id=bu.id AND s.sales_background)
ON CONFLICT (business_unit_id,key) DO UPDATE SET value=EXCLUDED.value;
